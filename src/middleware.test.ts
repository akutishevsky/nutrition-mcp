import {
    test,
    expect,
    mock,
    beforeEach,
    afterEach,
    afterAll,
    spyOn,
} from "bun:test";
import { Hono } from "hono";
import * as actualSupabase from "./supabase.js";

// Snapshot before mocking — restoring from the live namespace is a no-op
// because Bun patches it in place (see mcp.test.ts).
const realSupabase = { ...actualSupabase };

// middleware.ts only reaches Supabase to resolve a bearer token, so stubbing
// that one export is enough to exercise the whole auth path offline. Counting
// the calls also lets us prove a banned IP is shed *before* any token lookup.
//
// mock.module swaps the module for the whole test *process*, not just this
// file, so the real exports must be spread back in — replacing the module
// wholesale breaks every other suite that imports getSupabase/signInUser — and
// restored afterwards so no later file sees the stub.
let tokenLookups = 0;
let supabaseAvailable = true;
mock.module("./supabase.js", () => ({
    ...actualSupabase,
    getUserIdByToken: async (token: string) => {
        tokenLookups++;
        if (!supabaseAvailable) return { status: "unavailable" };
        return token === "valid-token"
            ? { status: "valid", userId: "user-1" }
            : { status: "invalid" };
    },
}));
afterAll(() => {
    mock.module("./supabase.js", () => realSupabase);
});

const {
    authenticateBearer,
    banRepeatAuthFailures,
    getClientIp,
    rateLimit,
    rateLimitAuth,
} = await import("./middleware.js");
const { _resetBuckets } = await import("./rate-limit.js");

// Mirrors the /mcp wiring in index.ts: the ban guard runs ahead of the bearer
// check, and the outermost access log honours the suppression flag. Replicated
// rather than importing index.ts, which boots a server and warms widgets on
// import; the ordering asserted here is the thing that matters.
function buildApp() {
    const app = new Hono();
    const logs: string[] = [];
    app.use("*", async (c, next) => {
        await next();
        if (c.get("suppressAccessLog")) return;
        logs.push(`[req] ${c.req.method} ${c.req.path} ${c.res.status}`);
    });
    app.all("/mcp", banRepeatAuthFailures, authenticateBearer, rateLimit, (c) =>
        c.json({ ok: true }),
    );
    return { app, logs };
}

const from = (ip: string, token?: string) =>
    new Request("http://localhost/mcp", {
        method: "POST",
        headers: {
            "x-forwarded-for": ip,
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
    });

beforeEach(() => {
    _resetBuckets();
    tokenLookups = 0;
    supabaseAvailable = true;
});
afterEach(() => _resetBuckets());

test("unauthenticated /mcp is shed with 429 after the strike threshold", async () => {
    const { app } = buildApp();

    // The 20th failure trips the ban, but that request is already past the
    // guard, so it still answers 401. Only the next one is shed.
    for (let i = 0; i < 20; i++) {
        expect((await app.fetch(from("1.2.3.4"))).status).toBe(401);
    }

    const shed = await app.fetch(from("1.2.3.4"));
    expect(shed.status).toBe(429);
    expect(Number(shed.headers.get("Retry-After"))).toBeGreaterThan(0);
});

test("shed requests are kept out of the access log", async () => {
    const { app, logs } = buildApp();
    for (let i = 0; i < 20; i++) await app.fetch(from("5.6.7.8"));
    const beforeShedding = logs.length;

    for (let i = 0; i < 50; i++) await app.fetch(from("5.6.7.8"));

    // All 20 pre-ban 401s are logged; none of the 50 shed requests are. This is
    // the whole point of the change — one stuck client must not drown the log.
    expect(beforeShedding).toBe(20);
    expect(logs.length).toBe(20);
});

test("a newly tripped ban is announced exactly once", async () => {
    const { app } = buildApp();
    const logSpy = spyOn(console, "log").mockImplementation(() => {});
    try {
        for (let i = 0; i < 60; i++) await app.fetch(from("9.9.9.9"));
        const banLines = logSpy.mock.calls
            .map((args) => String(args[0]))
            .filter((line) => line.startsWith("[ban]"));
        expect(banLines).toHaveLength(1);
        // Masked to the same subnet granularity as the [req] access log.
        expect(banLines[0]).toContain("9.9.9.x");
    } finally {
        logSpy.mockRestore();
    }
});

test("a banned IP is shed without a token lookup", async () => {
    const { app } = buildApp();
    for (let i = 0; i < 20; i++) await app.fetch(from("4.4.4.4", "bad-token"));
    const lookupsBeforeBan = tokenLookups;

    for (let i = 0; i < 25; i++) await app.fetch(from("4.4.4.4", "bad-token"));

    // Shedding happens ahead of authenticateBearer, so the Supabase round trip
    // the ban is meant to save is genuinely never made.
    expect(lookupsBeforeBan).toBe(20);
    expect(tokenLookups).toBe(20);
});

test("a success resets strikes, so a shared IP is never banned", async () => {
    const { app } = buildApp();

    // The NAT case end-to-end: one broken client failing repeatedly alongside a
    // working one. Total failures far exceed the threshold, but never 20 in a
    // row, so the healthy users behind that egress IP keep working.
    for (let round = 0; round < 5; round++) {
        for (let i = 0; i < 19; i++) {
            expect((await app.fetch(from("7.7.7.7"))).status).toBe(401);
        }
        expect((await app.fetch(from("7.7.7.7", "valid-token"))).status).toBe(
            200,
        );
    }

    expect((await app.fetch(from("7.7.7.7"))).status).toBe(401);
});

test("a token lookup outage never bans anyone", async () => {
    const { app } = buildApp();
    supabaseAvailable = false;

    // Every token looks unverifiable while the database is down. If those
    // counted as strikes, the outage would ban the entire active user base and
    // keep them shed for 5-60 minutes after recovery.
    for (let i = 0; i < 100; i++) {
        expect((await app.fetch(from("3.3.3.3", "valid-token"))).status).toBe(
            503,
        );
    }

    supabaseAvailable = true;
    expect((await app.fetch(from("3.3.3.3", "valid-token"))).status).toBe(200);
});

test("a token lookup outage is a retryable 503, not a credential problem", async () => {
    const { app } = buildApp();
    supabaseAvailable = false;

    const res = await app.fetch(from("2.2.2.2", "valid-token"));
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("5");
    // This header is what sends an MCP client back through OAuth.
    expect(res.headers.get("WWW-Authenticate")).toBeNull();
    expect(await res.json()).toEqual({
        jsonrpc: "2.0",
        id: null,
        error: {
            code: -32000,
            message: "Unable to verify token right now, retry shortly",
        },
    });

    // A token the database did answer for is still a 401 with the challenge.
    supabaseAvailable = true;
    const bad = await app.fetch(from("2.2.2.2", "bad-token"));
    expect(bad.status).toBe(401);
    expect(bad.headers.get("WWW-Authenticate")).toContain("resource_metadata=");
});

test("bans are per-IP and do not affect other clients", async () => {
    const { app } = buildApp();
    for (let i = 0; i < 21; i++) await app.fetch(from("8.8.8.8"));

    expect((await app.fetch(from("8.8.8.8"))).status).toBe(429);
    expect((await app.fetch(from("8.8.4.4"))).status).toBe(401);
    expect((await app.fetch(from("8.8.4.4", "valid-token"))).status).toBe(200);
});

// Documentation ranges only (RFC 5737, RFC 3849).
const withHeaders = (headers: Record<string, string>, token?: string) =>
    new Request("http://localhost/mcp", {
        method: "POST",
        headers: {
            ...headers,
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
    });

async function resolvedIp(headers: Record<string, string>) {
    const app = new Hono();
    app.all("/mcp", (c) => c.text(getClientIp(c)));
    return (await app.fetch(withHeaders(headers))).text();
}

test("do-connecting-ip is the client IP when it holds one valid address", async () => {
    const others = {
        "x-forwarded-for": "198.51.100.1, 198.51.100.2",
        "x-real-ip": "198.51.100.3",
    };
    for (const ip of ["203.0.113.7", "2001:db8::7"]) {
        expect(await resolvedIp({ ...others, "do-connecting-ip": ip })).toBe(
            ip,
        );
    }
});

test("an invalid or missing do-connecting-ip falls back to the other headers", async () => {
    for (const value of [
        "",
        "unknown",
        "203.0.113",
        "203.0.113.7:443",
        "203.0.113.7, 203.0.113.8",
    ]) {
        const connecting = { "do-connecting-ip": value };
        expect(
            await resolvedIp({
                ...connecting,
                "x-forwarded-for": "198.51.100.1, 198.51.100.2",
                "x-real-ip": "198.51.100.3",
            }),
        ).toBe("198.51.100.1");
        expect(
            await resolvedIp({ ...connecting, "x-real-ip": "198.51.100.3" }),
        ).toBe("198.51.100.3");
        expect(await resolvedIp(connecting)).toBe("unknown");
    }
    expect(await resolvedIp({ "x-forwarded-for": "198.51.100.1" })).toBe(
        "198.51.100.1",
    );
    expect(await resolvedIp({})).toBe("unknown");
});

test("the auth rate limit is keyed on do-connecting-ip", async () => {
    const app = new Hono();
    app.all("/mcp", rateLimitAuth, (c) => c.json({ ok: true }));
    const send = (ip: string, forwardedFor: string) =>
        app.fetch(
            withHeaders({
                "do-connecting-ip": ip,
                "x-forwarded-for": forwardedFor,
            }),
        );

    const first = await send("203.0.113.7", "198.51.100.0");
    const limit = Number(first.headers.get("X-RateLimit-Limit"));
    for (let i = 1; i < limit; i++) {
        expect((await send("203.0.113.7", `198.51.100.${i}`)).status).toBe(200);
    }
    expect((await send("203.0.113.7", "192.0.2.1")).status).toBe(429);

    // Another client has its own bucket, whatever x-forwarded-for says.
    const other = await send("203.0.113.8", "192.0.2.1");
    expect(other.status).toBe(200);
    expect(other.headers.get("X-RateLimit-Remaining")).toBe(String(limit - 1));
});

test("the ban and its log line are keyed on do-connecting-ip", async () => {
    const { app } = buildApp();
    const send = (ip: string, forwardedFor: string, token?: string) =>
        app.fetch(
            withHeaders(
                { "do-connecting-ip": ip, "x-forwarded-for": forwardedFor },
                token,
            ),
        );
    const logSpy = spyOn(console, "log").mockImplementation(() => {});
    try {
        for (let i = 0; i < 20; i++) {
            expect((await send("203.0.113.7", `198.51.100.${i}`)).status).toBe(
                401,
            );
        }
        expect((await send("203.0.113.7", "192.0.2.1")).status).toBe(429);
        expect((await send("203.0.113.8", "192.0.2.1")).status).toBe(401);
        expect(
            (await send("203.0.113.8", "198.51.100.0", "valid-token")).status,
        ).toBe(200);

        const banLines = logSpy.mock.calls
            .map((args) => String(args[0]))
            .filter((line) => line.startsWith("[ban]"));
        expect(banLines).toHaveLength(1);
        expect(banLines[0]).toStartWith("[ban] 203.0.113.x ");
    } finally {
        logSpy.mockRestore();
    }
});

test("a success clears the strikes of its do-connecting-ip", async () => {
    const { app } = buildApp();
    const send = (forwardedFor: string, token?: string) =>
        app.fetch(
            withHeaders(
                {
                    "do-connecting-ip": "203.0.113.7",
                    "x-forwarded-for": forwardedFor,
                },
                token,
            ),
        );
    for (let i = 0; i < 19; i++) {
        expect((await send("198.51.100.1")).status).toBe(401);
    }
    expect((await send("198.51.100.2", "valid-token")).status).toBe(200);

    // Without the reset, the first of these would be the 20th strike.
    expect((await send("198.51.100.1")).status).toBe(401);
    expect((await send("198.51.100.1")).status).toBe(401);
});

test("a ban with no client address logs a dash", async () => {
    const { app } = buildApp();
    const logSpy = spyOn(console, "log").mockImplementation(() => {});
    try {
        for (let i = 0; i < 20; i++) await app.fetch(withHeaders({}));
        expect(String(logSpy.mock.calls[0]?.[0])).toStartWith("[ban] - ");
    } finally {
        logSpy.mockRestore();
    }
});
