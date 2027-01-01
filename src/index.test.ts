import { test, expect, describe, afterEach, spyOn } from "bun:test";

import { Hono } from "hono";
import {
    app,
    buildWrappedCsp,
    createAppPageHandler,
    isFrameableWidgetResponse,
    setShuttingDownForTest,
    LANDING_CSP,
    SITE_CSP,
    buildLandingCsp,
    WRAPPED_CSP,
} from "./index.js";
import { WIDGET_CSP } from "./dashboard-api.js";
import { DashboardSessionThrottledError } from "./dashboard-auth.js";
import { _resetBuckets } from "./rate-limit.js";
import { VERSIONED_ASSETS, assetHash } from "./asset-version.js";

// The shutdown gate (src/index.ts) exists because closing the MCP handler while
// Bun.serve keeps accepting turns every in-flight POST /mcp into a 500 that a
// connector reads as a tool failure. The fix is only worth anything if the gate
// sits in the right place in the middleware chain: AFTER cors (so a browser
// client sees the 503 instead of an opaque CORS error) and BEFORE
// authenticateBearer and the /mcp route (so it answers without doing work).
//
// Position is not something a unit test of the middleware in isolation can
// check, so these drive the real `app` — importing it is side-effect free
// because the boot block is guarded on import.meta.main.
//
// Every assertion below is about ORDER. If someone later moves the gate under
// app.route("/", createOAuthRouter()) or under the /mcp chain, the responses
// change from 503 to 401/200 and these fail.

afterEach(() => {
    setShuttingDownForTest(false);
});

describe("the shutdown gate", () => {
    test("is inert until shutdown begins", async () => {
        // Baseline: without the flag, /mcp reaches authenticateBearer and is
        // rejected for the missing token. This is what proves the 503s below
        // come from the gate and not from something else refusing the request.
        const r = await app.request("http://x/mcp", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
        });
        expect(r.status).toBe(401);
    });

    test("runs before authenticateBearer on /mcp", async () => {
        setShuttingDownForTest(true);
        const r = await app.request("http://x/mcp", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
        });
        // 503 rather than the 401 the same request gets above: the gate got
        // there first. A gate registered after the /mcp chain would 401.
        expect(r.status).toBe(503);
        expect(r.headers.get("Retry-After")).toBe("1");
    });

    test("answers /mcp in the JSON-RPC envelope a client can surface", async () => {
        setShuttingDownForTest(true);
        const r = await app.request("http://x/mcp", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
        });
        const body = (await r.json()) as {
            jsonrpc?: string;
            id?: unknown;
            error?: { code?: number; message?: string };
        };
        // The flat {"error": …} shape used elsewhere in index.ts is not
        // something an MCP client can surface — it reports a bare transport
        // failure with no reason.
        expect(body.jsonrpc).toBe("2.0");
        expect(body.id).toBeNull();
        expect(body.error?.code).toBe(-32000);
        expect(body.error?.message).toContain("shutting down");
    });

    test("runs before the OAuth router and the landing page", async () => {
        setShuttingDownForTest(true);
        for (const path of [
            "/",
            "/authorize",
            "/api/stats",
            "/.well-known/security.txt",
        ]) {
            const r = await app.request(`http://x${path}`);
            expect({ path, status: r.status }).toEqual({ path, status: 503 });
            expect(r.headers.get("Retry-After")).toBe("1");
            expect(await r.json()).toEqual({ error: "shutting_down" });
        }
    });

    test("gates /health too, so the load balancer stops routing here", async () => {
        setShuttingDownForTest(true);
        const r = await app.request("http://x/health");
        // Deliberate: a health check that starts failing is how the platform
        // learns to drain this instance. If someone exempts /health to keep it
        // "green", the drain stops working and this test should stop them.
        expect(r.status).toBe(503);
    });

    test("sits after cors, so the refusal still carries Allow-Origin", async () => {
        setShuttingDownForTest(true);
        const r = await app.request("http://x/mcp", {
            method: "POST",
            headers: {
                "content-type": "application/json",
                Origin: "http://localhost:3000",
            },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
        });
        expect(r.status).toBe(503);
        // Without this a browser client sees an opaque CORS error rather than
        // the reason it was refused.
        expect(r.headers.get("Access-Control-Allow-Origin")).toBe(
            "http://localhost:3000",
        );
    });

    test("lets cors answer preflights itself, gate or no gate", async () => {
        setShuttingDownForTest(true);
        const r = await app.request("http://x/mcp", {
            method: "OPTIONS",
            headers: {
                Origin: "http://localhost:3000",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "Mcp-Param-Foo",
            },
        });
        // cors() short-circuits OPTIONS without calling next(), so a preflight
        // never reaches the gate. This is what keeps the browser's preflight
        // from failing during a drain.
        expect(r.status).toBe(204);
    });
});

// RFC 6749 §5.1: every /token response is no-store, including the ones the
// app answers before the request reaches the OAuth router (which sets the
// headers for its own responses).
describe("/token responses answered before the OAuth router", () => {
    test("the body-limit 413 is no-store", async () => {
        const r = await app.request("http://x/token", {
            method: "POST",
            headers: {
                "content-type": "application/x-www-form-urlencoded",
                "content-length": String(2 * 1024 * 1024),
            },
            body: "grant_type=" + "a".repeat(2 * 1024 * 1024),
        });
        expect(r.status).toBe(413);
        expect(r.headers.get("Cache-Control")).toBe("no-store");
        expect(r.headers.get("Pragma")).toBe("no-cache");
    });

    test("the shutdown gate's 503 is no-store", async () => {
        setShuttingDownForTest(true);
        const r = await app.request("http://x/token", {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: "grant_type=refresh_token",
        });
        expect(r.status).toBe(503);
        expect(r.headers.get("Cache-Control")).toBe("no-store");
        expect(r.headers.get("Pragma")).toBe("no-cache");
    });
});

// One `[oauth] token …` line per /token call, the two app-level short circuits
// included: the router never sees those, so index.ts logs them itself — and
// must not add a second line for a call the router did log.
describe("/token log line", () => {
    async function tokenLines(init: RequestInit): Promise<string[]> {
        const warn = spyOn(console, "warn").mockImplementation(() => {});
        const log = spyOn(console, "log").mockImplementation(() => {});
        try {
            await app.request("http://x/token", { method: "POST", ...init });
            return [...warn.mock.calls, ...log.mock.calls]
                .map((c) => String(c[0]))
                .filter((l) => l.startsWith("[oauth] token "));
        } finally {
            warn.mockRestore();
            log.mockRestore();
        }
    }

    test("the body-limit 413 logs one line", async () => {
        expect(
            await tokenLines({
                headers: {
                    "content-type": "application/x-www-form-urlencoded",
                    "content-length": String(2 * 1024 * 1024),
                },
                body: "grant_type=" + "a".repeat(2 * 1024 * 1024),
            }),
        ).toEqual([
            "[oauth] token grant=unknown result=payload_too_large client=none",
        ]);
    });

    test("the shutdown gate's 503 logs one line", async () => {
        setShuttingDownForTest(true);
        expect(
            await tokenLines({
                headers: {
                    "content-type": "application/x-www-form-urlencoded",
                },
                body: "grant_type=refresh_token",
            }),
        ).toEqual([
            "[oauth] token grant=unknown result=shutting_down client=none",
        ]);
    });

    test("a call the router answers logs only the router's line", async () => {
        const lines = await tokenLines({
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: "grant_type=password",
        });
        expect(lines).toHaveLength(1);
        expect(lines[0]).toStartWith("[oauth] token grant=unsupported ");
    });
});

describe("CORS allow-headers", () => {
    test("reflects the requested headers, covering the Mcp-Param-* family", async () => {
        // A static allowHeaders list cannot cover Mcp-Param-*, which is
        // open-ended by protocol. Reflection is safe here only because `origin`
        // is a strict allowlist and credentials is false — if someone adds
        // credentials:true, that pairing becomes unsafe and this test's comment
        // is the warning.
        const r = await app.request("http://x/mcp", {
            method: "OPTIONS",
            headers: {
                Origin: "http://localhost:3000",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers":
                    "Mcp-Param-Foo, Mcp-Method, Authorization",
            },
        });
        expect(r.status).toBe(204);
        expect(r.headers.get("Access-Control-Allow-Headers")).toBe(
            "Mcp-Param-Foo,Mcp-Method,Authorization",
        );
    });

    test("refuses an origin outside the allowlist", async () => {
        const r = await app.request("http://x/mcp", {
            method: "OPTIONS",
            headers: {
                Origin: "https://evil.example",
                "Access-Control-Request-Method": "POST",
            },
        });
        expect(r.headers.get("Access-Control-Allow-Origin")).toBeNull();
    });
});

describe("GET /api/patreon-posts", () => {
    test("returns [] when Patreon credentials are not configured", async () => {
        const saved = {
            id: process.env.PATREON_CLIENT_ID,
            secret: process.env.PATREON_CLIENT_SECRET,
            campaign: process.env.PATREON_CAMPAIGN_ID,
        };
        delete process.env.PATREON_CLIENT_ID;
        delete process.env.PATREON_CLIENT_SECRET;
        delete process.env.PATREON_CAMPAIGN_ID;
        try {
            const r = await app.request("http://x/api/patreon-posts");
            expect(r.status).toBe(200);
            expect(await r.json()).toEqual([]);
        } finally {
            if (saved.id !== undefined)
                process.env.PATREON_CLIENT_ID = saved.id;
            if (saved.secret !== undefined)
                process.env.PATREON_CLIENT_SECRET = saved.secret;
            if (saved.campaign !== undefined)
                process.env.PATREON_CAMPAIGN_ID = saved.campaign;
        }
    });
});

// The login page's two forms both answer with a redirect off this origin:
// POST /authorize/google to accounts.google.com, and POST /approve to the
// client's redirect_uri (claude.ai, a custom scheme, a loopback port). CSP's
// form-action governs those redirects too, and it does NOT fall back to
// default-src — so today, with no form-action, neither form is constrained.
// Adding `form-action 'self'` for hardening would silently break Google
// sign-in in Chrome; this makes that a test failure instead. /authorize with
// no client_id is refused before any store lookup, so this needs no database.
describe("Content-Security-Policy on the OAuth login flow", () => {
    test("form-action, if ever set, still lets the Google form reach Google", async () => {
        const r = await app.request("http://x/authorize");
        const csp = r.headers.get("Content-Security-Policy");
        expect(csp).toBeTruthy();
        const directives = new Map(
            csp!
                .split(";")
                .map((d) => d.trim().split(/\s+/))
                .filter((parts) => parts[0])
                .map((parts) => [parts[0]!, parts.slice(1)] as const),
        );
        const formAction = directives.get("form-action");
        if (formAction !== undefined) {
            expect(formAction).toContain("'self'");
            expect(formAction).toContain("https://accounts.google.com");
        }
    });
});

// HSTS pins browsers to https for a year, so it must only go out on a request
// that actually arrived over https — via the proxy's x-forwarded-proto (DO and
// Cloudflare terminate TLS), or the URL's own scheme with no proxy. A plain
// http://localhost dev server must never send it: it would pin the developer's
// browser to an https localhost that isn't there. /health is the cheapest
// route (no database), and the header comes from the app-wide middleware, so
// what holds there holds everywhere.
describe("Strict-Transport-Security", () => {
    const HSTS = "max-age=31536000; includeSubDomains";

    test("is sent on a request forwarded as https", async () => {
        const r = await app.request("http://x/health", {
            headers: { "x-forwarded-proto": "https" },
        });
        expect(r.headers.get("Strict-Transport-Security")).toBe(HSTS);
    });

    test("is sent on a direct https request", async () => {
        const r = await app.request("https://x/health");
        expect(r.headers.get("Strict-Transport-Security")).toBe(HSTS);
    });

    test("is sent on the login flow's error responses too", async () => {
        const r = await app.request("http://x/authorize", {
            headers: { "x-forwarded-proto": "https" },
        });
        expect(r.status).toBe(400);
        expect(r.headers.get("Strict-Transport-Security")).toBe(HSTS);
    });

    test("is absent on plain http", async () => {
        const r = await app.request("http://localhost/health");
        expect(r.headers.get("Strict-Transport-Security")).toBeNull();
    });

    // The proxy's word wins over the URL, exactly as getBaseUrl reads it.
    test("is absent when the proxy says the client used http", async () => {
        const r = await app.request("https://x/health", {
            headers: { "x-forwarded-proto": "http" },
        });
        expect(r.headers.get("Strict-Transport-Security")).toBeNull();
    });
});

// The public pages load Google Analytics and Microsoft Clarity only after the
// consent banner's Accept, but the CSP is what lets them load at all — and a
// host added here is one more place a page can send visitors' requests. These
// pin the three directives the analytics hosts live in, token for token, so
// widening or narrowing any of them is a deliberate edit (and a reminder that
// a new tracker also touches the privacy policy in every locale).
describe("Content-Security-Policy on the public site", () => {
    async function directives() {
        const r = await app.request("http://x/");
        const csp = r.headers.get("Content-Security-Policy");
        expect(csp).toBeTruthy();
        return new Map(
            csp!
                .split(";")
                .map((d) => d.trim().split(/\s+/))
                .filter((parts) => parts[0])
                .map((parts) => [parts[0]!, parts.slice(1)] as const),
        );
    }
    const sorted = (xs: readonly string[] | undefined) =>
        [...(xs ?? [])].sort();

    test("script-src", async () => {
        const d = await directives();
        expect(sorted(d.get("script-src"))).toEqual(
            sorted([
                "'self'",
                "'unsafe-inline'",
                "https://www.googletagmanager.com",
                "https://*.clarity.ms",
            ]),
        );
    });

    test("connect-src", async () => {
        const d = await directives();
        expect(sorted(d.get("connect-src"))).toEqual(
            sorted([
                "'self'",
                "https://www.google-analytics.com",
                "https://*.google-analytics.com",
                "https://*.analytics.google.com",
                "https://analytics.google.com",
                "https://www.google.com",
                "https://*.googletagmanager.com",
                "https://*.clarity.ms",
                "https://c.bing.com",
            ]),
        );
    });

    test("img-src", async () => {
        const d = await directives();
        expect(sorted(d.get("img-src"))).toEqual(
            sorted([
                "'self'",
                "https://www.googletagmanager.com",
                "https://*.clarity.ms",
                "https://c.bing.com",
            ]),
        );
    });

    // Fonts and icons are self-hosted (public/fonts, the /icons.svg sprite):
    // no Google Fonts, no jsDelivr.
    test("style-src and font-src are first-party only", async () => {
        const d = await directives();
        expect(sorted(d.get("style-src"))).toEqual(
            sorted(["'self'", "'unsafe-inline'"]),
        );
        expect(d.get("font-src")).toEqual(["'self'"]);
    });

    test("serves a self-hosted font as font/woff2", async () => {
        const css = await (await app.request("http://x/styles.css")).text();
        const font = css.match(/\/fonts\/[\w.-]+\.woff2/)?.[0];
        expect(font).toBeTruthy();
        const r = await app.request(`https://x${font}`);
        expect(r.status).toBe(200);
        expect(r.headers.get("Content-Type")).toBe("font/woff2");
        expect(r.headers.get("Cache-Control")).toBe(
            "public, max-age=31536000, immutable",
        );
    });
});

describe("GET /.well-known/security.txt", () => {
    test("serves the RFC 9116 file as plain text", async () => {
        const r = await app.request("http://x/.well-known/security.txt");
        expect(r.status).toBe(200);
        expect(r.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
        expect(r.headers.get("X-Content-Type-Options")).toBe("nosniff");
        const body = await r.text();
        expect(body).toContain("Contact: mailto:anton@nutrition-mcp.com\n");
        const expires = body.match(/^Expires: (.+)$/m)![1]!;
        expect(new Date(expires).getTime()).toBeGreaterThan(Date.now());
    });

    test("Canonical ignores a forged x-forwarded-host", async () => {
        const r = await app.request("http://x/.well-known/security.txt", {
            headers: { "x-forwarded-host": "evil.example" },
        });
        const body = await r.text();
        expect(body).toContain(
            "Canonical: https://nutrition-mcp.com/.well-known/security.txt\n",
        );
        expect(body).not.toContain("evil.example");
    });

    test("/security.txt redirects to the well-known path", async () => {
        const r = await app.request("http://x/security.txt");
        expect(r.status).toBe(301);
        expect(r.headers.get("Location")).toBe("/.well-known/security.txt");
    });
});

// The star count is fetched by the server, never by a visitor's browser (the
// privacy policy says so). The route's counter is module state, so this only
// exercises the failure path: GitHub refusing must answer null quickly with a
// short cache, and must not be retried on the very next request.
describe("GET /api/github-stars", () => {
    test("answers null when GitHub fails, and caches the failure", async () => {
        const spy = spyOn(globalThis, "fetch").mockImplementation(
            (async () =>
                new Response("rate limited", {
                    status: 403,
                })) as unknown as typeof fetch,
        );
        const errSpy = spyOn(console, "error").mockImplementation(() => {});
        try {
            const r = await app.request("http://x/api/github-stars");
            expect(r.status).toBe(200);
            expect(await r.json()).toEqual({ stars: null });
            expect(r.headers.get("Cache-Control")).toBe("public, max-age=300");
            expect(spy).toHaveBeenCalledTimes(1);
            expect(String(spy.mock.calls[0]![0])).toStartWith(
                "https://api.github.com/repos/",
            );

            const again = await app.request("http://x/api/github-stars");
            expect(await again.json()).toEqual({ stars: null });
            expect(spy).toHaveBeenCalledTimes(1);
        } finally {
            spy.mockRestore();
            errSpy.mockRestore();
        }
    });
});

// The "Plugged Apple" icon set. /favicon.ico and the PNGs are the MCP server
// icon too (src/mcp.ts), so their paths and types are part of the contract.
describe("icon files", () => {
    test.each([
        ["/favicon.ico", "image/x-icon"],
        ["/favicon.svg", "image/svg+xml"],
        ["/apple-touch-icon.png", "image/png"],
        ["/icon-192.png", "image/png"],
        ["/icon-512.png", "image/png"],
        ["/demo-poster.webp", "image/webp"],
    ])("%s is served as %s", async (path, type) => {
        const r = await app.request(`http://x${path}`);
        expect(r.status).toBe(200);
        expect(r.headers.get("content-type")).toStartWith(type);
        expect((await r.arrayBuffer()).byteLength).toBeGreaterThan(0);
    });
});

// Apple Health sync (src/health-sync-routes.ts) is mounted on the real app,
// with CORS kept off its paths and its own `ok` envelope on the refusals the
// app answers before the router. Every request below is refused without a
// database call (no token, a gate, a body limit, a preflight).
describe("Apple Health sync routes", () => {
    afterEach(() => _resetBuckets());

    test("are mounted, answering in the ok envelope", async () => {
        const r = await app.request("http://x/api/v1/health-sync/pending");
        expect(r.status).toBe(401);
        expect(r.headers.get("Cache-Control")).toBe("private, no-store");
        expect(await r.json()).toMatchObject({
            ok: false,
            error: "invalid_token",
        });
    });

    test("never reflect an allowed Origin", async () => {
        for (const [path, method] of [
            ["/api/v1/health-sync/pending", "GET"],
            ["/api/v1/health-sync/start", "OPTIONS"],
            ["/health-sync/connect/short", "GET"],
            ["/health-sync/callback", "OPTIONS"],
        ] as const) {
            const r = await app.request(`http://x${path}`, {
                method,
                headers: {
                    Origin: "http://localhost:3000",
                    "Access-Control-Request-Method": "POST",
                    "Access-Control-Request-Headers": "Authorization",
                },
            });
            expect({
                path,
                method,
                acao: r.headers.get("Access-Control-Allow-Origin"),
                acah: r.headers.get("Access-Control-Allow-Headers"),
            }).toEqual({ path, method, acao: null, acah: null });
        }
        // The same Origin still gets CORS on /mcp.
        const mcp = await app.request("http://x/mcp", {
            method: "OPTIONS",
            headers: {
                Origin: "http://localhost:3000",
                "Access-Control-Request-Method": "POST",
            },
        });
        expect(mcp.headers.get("Access-Control-Allow-Origin")).toBe(
            "http://localhost:3000",
        );
    });

    test("the connect page keeps its own CSP, not the site's analytics one", async () => {
        const r = await app.request("http://x/health-sync/connect/short");
        expect(r.status).toBe(404);
        const csp = r.headers.get("Content-Security-Policy")!;
        expect(csp).toContain("default-src 'none'");
        expect(csp).not.toContain("clarity");
        expect(r.headers.get("Referrer-Policy")).toBe("no-referrer");
    });

    test("the access log never prints a connect link's id", async () => {
        const log = spyOn(console, "log").mockImplementation(() => {});
        const warn = spyOn(console, "warn").mockImplementation(() => {});
        try {
            // Not id-shaped, so the route answers without a database call;
            // the access log runs for every path all the same.
            const id = "never.in.the.log";
            const r = await app.request(`http://x/health-sync/connect/${id}`);
            expect(r.status).toBe(404);
            const out = [...log.mock.calls, ...warn.mock.calls].map((a) =>
                a.map(String).join(" "),
            );
            expect(out).toContainEqual(
                expect.stringContaining(
                    "[req] GET /health-sync/connect/:id 404",
                ),
            );
            for (const line of out) expect(line).not.toContain(id);
        } finally {
            log.mockRestore();
            warn.mockRestore();
        }
    });

    test("the access log masks the same client IP the limits use", async () => {
        const log = spyOn(console, "log").mockImplementation(() => {});
        try {
            const send = (headers: Record<string, string>) =>
                app.request("http://x/health-sync/connect/short", { headers });
            await send({
                "do-connecting-ip": "203.0.113.7",
                "x-forwarded-for": "198.51.100.1",
            });
            await send({ "x-forwarded-for": "198.51.100.1" });
            await send({});
            const ips = log.mock.calls
                .map((a) => String(a[0]))
                .filter((line) => line.startsWith("[req]"))
                .map((line) => line.match(/ ip=(\S+)/)?.[1]);
            expect(ips).toEqual(["203.0.113.x", "198.51.100.x", "-"]);
        } finally {
            log.mockRestore();
        }
    });

    test("the shutdown gate answers the API in the envelope", async () => {
        setShuttingDownForTest(true);
        const r = await app.request("http://x/api/v1/health-sync/pending");
        expect(r.status).toBe(503);
        expect(r.headers.get("Retry-After")).toBe("1");
        expect(await r.json()).toMatchObject({
            ok: false,
            error: "unavailable",
        });
    });

    test("the body limit answers the API in the envelope", async () => {
        const r = await app.request("http://x/api/v1/health-sync/ack", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "x".repeat(1024 * 1024 + 1),
        });
        expect(r.status).toBe(413);
        expect(await r.json()).toMatchObject({
            ok: false,
            error: "bad_request",
        });
    });
});

// The web dashboard (src/dashboard-auth.ts, src/dashboard-api.ts). Every
// request below is answered without a database call: no session cookie means
// signed out, the widget HTML is assembled from files, and the gate, the body
// limit and CORS answer before any route.
describe("web dashboard", () => {
    afterEach(() => _resetBuckets());

    const cspDirectives = (csp: string | null) =>
        new Map(
            (csp ?? "")
                .split(";")
                .map((d) => d.trim().split(/\s+/))
                .filter((parts) => parts[0])
                .map((parts) => [parts[0]!, parts.slice(1)] as const),
        );

    test("the landing pages also allow YouTube's no-cookie player, and nothing else new", async () => {
        for (const path of ["/", "/de", "/ja"]) {
            const r = await app.request(`http://x${path}`);
            const csp = r.headers.get("Content-Security-Policy");
            expect({ path, csp }).toEqual({ path, csp: LANDING_CSP });
        }
        const landing = cspDirectives(LANDING_CSP);
        for (const [k, v] of cspDirectives(SITE_CSP))
            expect({ k, v: landing.get(k) }).toEqual({
                k,
                v:
                    k === "frame-src"
                        ? [...v, "https://www.youtube-nocookie.com"]
                        : v,
            });
        expect(() => buildLandingCsp("default-src 'self'")).toThrow();
    });

    test("the site CSP allows same-origin frames, and only those", async () => {
        const r = await app.request("http://x/tools");
        const d = cspDirectives(r.headers.get("Content-Security-Policy"));
        expect(d.get("frame-src")).toEqual(["'self'"]);
        expect(d.get("frame-ancestors")).toEqual(["'none'"]);
        expect(r.headers.get("X-Frame-Options")).toBe("DENY");
    });

    test("a widget can be framed by the site, with its own locked-down CSP", async () => {
        const r = await app.request(
            "http://x/dashboard/widget/nutrition-summary",
        );
        expect(r.status).toBe(200);
        expect(r.headers.get("X-Frame-Options")).not.toBe("DENY");
        const d = cspDirectives(r.headers.get("Content-Security-Policy"));
        expect(d.get("frame-ancestors")).toEqual(["'self'"]);
        expect(d.get("default-src")).toEqual(["'none'"]);
        // Not the site policy: no analytics host reaches a widget.
        expect(r.headers.get("Content-Security-Policy")).not.toContain(
            "clarity",
        );
    });

    test("only the widget HTML is frameable: the route's 404 is DENY with the site CSP", async () => {
        const ok = await app.request(
            "http://x/dashboard/widget/nutrition-summary",
        );
        expect(ok.status).toBe(200);
        expect(ok.headers.get("X-Frame-Options")).toBeNull();
        const etag = ok.headers.get("ETag")!;
        const notModified = await app.request(
            "http://x/dashboard/widget/nutrition-summary",
            { headers: { "If-None-Match": etag } },
        );
        expect(notModified.status).toBe(304);
        expect(notModified.headers.get("X-Frame-Options")).toBeNull();

        for (const path of [
            "/dashboard/widget/no-such-widget",
            "/dashboard/widget/",
            "/dashboard/widget/nutrition-summary/extra",
        ]) {
            const r = await app.request(`http://x${path}`);
            expect(r.status).toBeGreaterThanOrEqual(400);
            expect({ path, xfo: r.headers.get("X-Frame-Options") }).toEqual({
                path,
                xfo: "DENY",
            });
            const d = cspDirectives(r.headers.get("Content-Security-Policy"));
            expect(d.get("frame-ancestors")).toEqual(["'none'"]);
        }
    });

    test("isFrameableWidgetResponse needs the prefix, a non-error status and the widget CSP", () => {
        const res = (status: number, csp?: string) =>
            new Response(status === 304 ? null : "x", {
                status,
                headers: csp ? { "Content-Security-Policy": csp } : {},
            });
        const p = "/dashboard/widget/trends";
        expect(isFrameableWidgetResponse(p, res(200, WIDGET_CSP))).toBe(true);
        expect(isFrameableWidgetResponse(p, res(304, WIDGET_CSP))).toBe(true);
        // A 500 that somehow carried the widget CSP is still not frameable.
        expect(isFrameableWidgetResponse(p, res(500, WIDGET_CSP))).toBe(false);
        expect(isFrameableWidgetResponse(p, res(404))).toBe(false);
        expect(isFrameableWidgetResponse(p, res(200))).toBe(false);
        expect(
            isFrameableWidgetResponse("/dashboard", res(200, WIDGET_CSP)),
        ).toBe(false);
    });

    test("the framing exemption covers the widget prefix only", async () => {
        for (const path of [
            "/dashboard",
            "/dashboard/login",
            "/api/dashboard/session",
        ]) {
            const r = await app.request(`http://x${path}`);
            expect({ path, xfo: r.headers.get("X-Frame-Options") }).toEqual({
                path,
                xfo: "DENY",
            });
        }
    });

    test("a signed-out visit is sent to sign-in in its own locale", async () => {
        for (const [path, locale] of [
            ["/dashboard", "en"],
            ["/de/dashboard", "de"],
            ["/ja/dashboard", "ja"],
        ] as const) {
            const r = await app.request(`http://x${path}`);
            expect({ path, status: r.status }).toEqual({ path, status: 302 });
            expect(r.headers.get("Location")).toBe(
                `/dashboard/login?locale=${locale}`,
            );
            expect(r.headers.get("Cache-Control")).toBe("private, no-store");
            expect(r.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
        }
    });

    test("dashboard pages send Referrer-Policy same-origin; every other page keeps no-referrer", async () => {
        // Under no-referrer a browser sends `Origin: null` on the Sign out
        // form post, which /dashboard/logout could not tell from a forgery.
        for (const path of ["/dashboard", "/de/dashboard"]) {
            const r = await app.request(`http://x${path}`);
            expect(r.headers.get("Referrer-Policy")).toBe("same-origin");
        }
        const home = await app.request("http://x/");
        expect(home.headers.get("Referrer-Policy")).toBe("no-referrer");
    });

    describe("the signed-in page shell", () => {
        const page = (
            deps: Parameters<typeof createAppPageHandler>[2],
            locale = "de",
        ) => {
            const h = new Hono();
            h.get("/p", createAppPageHandler(locale, "/shell.html", deps));
            return h;
        };
        const signedIn = async () => "user-1";

        test("is read from disk once, then served from memory with an ETag", async () => {
            let reads = 0;
            const h = page({
                readUserId: signedIn,
                readFile: async () => {
                    reads++;
                    return "<!doctype html><p>shell</p>";
                },
            });
            const a = await h.request("http://x/p");
            const b = await h.request("http://x/p");
            expect(a.status).toBe(200);
            expect(await b.text()).toBe("<!doctype html><p>shell</p>");
            expect(reads).toBe(1);
            expect(a.headers.get("ETag")).toMatch(/^"[0-9a-f]{32}"$/);
            expect(b.headers.get("ETag")).toBe(a.headers.get("ETag"));
            expect(a.headers.get("Cache-Control")).toBe("private, no-cache");
            expect(a.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
            expect(a.headers.get("Referrer-Policy")).toBe("same-origin");
        });

        test("a matching If-None-Match is a 304 for a signed-in visit", async () => {
            const h = page({
                readUserId: signedIn,
                readFile: async () => "shell",
            });
            const etag = (await h.request("http://x/p")).headers.get("ETag")!;
            for (const inm of [etag, `W/${etag}`, `"other", ${etag}`]) {
                const r = await h.request("http://x/p", {
                    headers: { "If-None-Match": inm },
                });
                expect({ inm, status: r.status }).toEqual({ inm, status: 304 });
                expect(r.headers.get("ETag")).toBe(etag);
                expect(r.headers.get("Cache-Control")).toBe(
                    "private, no-cache",
                );
            }
            const miss = await h.request("http://x/p", {
                headers: { "If-None-Match": '"other"' },
            });
            expect(miss.status).toBe(200);
        });

        test("the session check runs before any 304: signed out is still a redirect", async () => {
            let signedInNow = true;
            let checks = 0;
            const h = page({
                readUserId: async () => {
                    checks++;
                    return signedInNow ? "user-1" : null;
                },
                readFile: async () => "shell",
            });
            const etag = (await h.request("http://x/p")).headers.get("ETag")!;
            signedInNow = false;
            const r = await h.request("http://x/p", {
                headers: { "If-None-Match": etag },
            });
            expect(r.status).toBe(302);
            expect(r.headers.get("Location")).toBe(
                "/dashboard/login?locale=de",
            );
            expect(r.headers.get("Cache-Control")).toBe("private, no-store");
            expect(r.headers.get("ETag")).toBeNull();
            expect(checks).toBe(2);
        });

        test("throttled and unavailable stay no-store and never read the file", async () => {
            let reads = 0;
            const readFile = async () => {
                reads++;
                return "shell";
            };
            const warn = spyOn(console, "warn").mockImplementation(() => {});
            const error = spyOn(console, "error").mockImplementation(() => {});
            try {
                const throttled = await page({
                    readUserId: async () => {
                        throw new DashboardSessionThrottledError(30);
                    },
                    readFile,
                }).request("http://x/p");
                expect(throttled.status).toBe(429);
                expect(throttled.headers.get("Cache-Control")).toBe(
                    "private, no-store",
                );
                const down = await page({
                    readUserId: async () => {
                        throw new Error("store down");
                    },
                    readFile,
                }).request("http://x/p");
                expect(down.status).toBe(503);
                expect(down.headers.get("Cache-Control")).toBe(
                    "private, no-store",
                );
                expect(reads).toBe(0);
            } finally {
                warn.mockRestore();
                error.mockRestore();
            }
        });

        test("a missing file is a 500 and is retried, not cached", async () => {
            let present = false;
            const h = page({
                readUserId: signedIn,
                readFile: async () => {
                    if (!present) throw new Error("ENOENT");
                    return "shell";
                },
            });
            h.onError((_e, c) => c.text("err", 500));
            expect((await h.request("http://x/p")).status).toBe(500);
            present = true;
            expect((await h.request("http://x/p")).status).toBe(200);
        });

        test("the real routes serve the generated shell from disk", async () => {
            // Same handler, real reader: the generated English page.
            const real = new Hono();
            real.get(
                "/dashboard",
                createAppPageHandler("en", "./public/dashboard.html", {
                    readUserId: signedIn,
                }),
            );
            const r = await real.request("http://x/dashboard");
            expect(r.status).toBe(200);
            expect(await r.text()).toContain("<html");
        });
    });

    test("the trailing-slash variant redirects to the page", async () => {
        const r = await app.request("http://x/fr/dashboard/");
        expect(r.status).toBe(301);
        expect(r.headers.get("Location")).toBe("/fr/dashboard");
    });

    test("never sends CORS headers, even to an allowed Origin", async () => {
        for (const [path, method] of [
            ["/api/dashboard/session", "GET"],
            ["/api/dashboard/status", "OPTIONS"],
            ["/dashboard", "GET"],
            ["/dashboard/logout", "OPTIONS"],
        ] as const) {
            const r = await app.request(`http://x${path}`, {
                method,
                headers: {
                    Origin: "http://localhost:3000",
                    "Access-Control-Request-Method": "GET",
                },
            });
            expect({
                path,
                method,
                acao: r.headers.get("Access-Control-Allow-Origin"),
                acac: r.headers.get("Access-Control-Allow-Credentials"),
            }).toEqual({ path, method, acao: null, acac: null });
        }
    });

    test("the dashboard routers leave every other route alone", async () => {
        // A router-level use("*") would be mounted at the root and run its
        // session check on every path; these would then 401.
        expect((await app.request("http://x/health")).status).toBe(200);
        expect((await app.request("http://x/robots.txt")).status).toBe(200);
    });

    test("the shutdown gate answers the API in the envelope", async () => {
        setShuttingDownForTest(true);
        const r = await app.request("http://x/api/dashboard/status");
        expect(r.status).toBe(503);
        expect(r.headers.get("Cache-Control")).toBe("private, no-store");
        expect(await r.json()).toMatchObject({
            ok: false,
            error: "unavailable",
        });
    });

    test("the body limit answers the API in the envelope", async () => {
        const r = await app.request("http://x/api/dashboard/status", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "x".repeat(1024 * 1024 + 1),
        });
        expect(r.status).toBe(413);
        expect(await r.json()).toMatchObject({
            ok: false,
            error: "bad_request",
        });
    });

    test("serves the client app as JavaScript", async () => {
        const r = await app.request("http://x/dashboard.js");
        expect(r.status).toBe(200);
        expect(r.headers.get("Content-Type")).toBe(
            "text/javascript; charset=utf-8",
        );
    });

    test("the wrapped API is mounted and answers signed out in the envelope", async () => {
        const r = await app.request("http://x/api/dashboard/wrapped");
        expect(r.status).toBe(401);
        expect(r.headers.get("Cache-Control")).toBe("private, no-store");
        expect(await r.json()).toMatchObject({
            ok: false,
            error: "unauthenticated",
        });
        setShuttingDownForTest(true);
        const down = await app.request("http://x/api/dashboard/wrapped");
        expect(down.status).toBe(503);
        expect(await down.json()).toMatchObject({
            ok: false,
            error: "unavailable",
        });
    });
});

describe("Nutrition Wrapped pages", () => {
    const cspDirectives = (csp: string | null) =>
        new Map(
            (csp ?? "")
                .split(";")
                .map((d) => d.trim().split(/\s+/))
                .filter((parts) => parts[0])
                .map((parts) => [parts[0]!, parts.slice(1)] as const),
        );

    test("WRAPPED_CSP is the site policy plus blob: images", () => {
        expect(WRAPPED_CSP).not.toBe(SITE_CSP);
        const site = cspDirectives(SITE_CSP);
        const wrapped = cspDirectives(WRAPPED_CSP);
        expect(wrapped.get("img-src")).toEqual([
            "'self'",
            "blob:",
            ...site.get("img-src")!.slice(1),
        ]);
        for (const [k, v] of site) {
            if (k !== "img-src")
                expect({ k, v: wrapped.get(k) }).toEqual({ k, v });
        }
    });

    test("buildWrappedCsp keeps blob: on a depersonalized SITE_CSP", () => {
        // The removals scripts/depersonalize.ts's CSP_RULES make (that script
        // rewrites files on import, so its rules are replicated here).
        const depersonalized = SITE_CSP.replace(
            / https:\/\/www\.google-analytics\.com https:\/\/\*\.google-analytics\.com https:\/\/\*\.analytics\.google\.com https:\/\/analytics\.google\.com https:\/\/www\.google\.com https:\/\/\*\.googletagmanager\.com/,
            "",
        )
            .replace(/ https:\/\/www\.googletagmanager\.com/g, "")
            .replace(
                / https:\/\/\*\.clarity\.ms(?: https:\/\/c\.bing\.com)?/g,
                "",
            );
        expect(cspDirectives(depersonalized).get("img-src")).toEqual([
            "'self'",
        ]);
        const wrapped = buildWrappedCsp(depersonalized);
        expect(cspDirectives(wrapped).get("img-src")).toEqual([
            "'self'",
            "blob:",
        ]);
        const site = cspDirectives(depersonalized);
        for (const [k, v] of site) {
            if (k !== "img-src")
                expect({ k, v: cspDirectives(wrapped).get(k) }).toEqual({
                    k,
                    v,
                });
        }
        expect(() => buildWrappedCsp("default-src 'self'")).toThrow();
    });

    test("/wrapped and every locale's page send WRAPPED_CSP", async () => {
        for (const path of ["/wrapped", "/de/wrapped", "/ja/wrapped"]) {
            const r = await app.request(`http://x${path}`);
            expect({ path, status: r.status }).toEqual({ path, status: 200 });
            const csp = r.headers.get("Content-Security-Policy");
            expect(csp).toBe(WRAPPED_CSP);
            const d = cspDirectives(csp);
            expect(d.get("img-src")).toContain("blob:");
            expect(d.get("img-src")).not.toContain("data:");
            expect(d.get("frame-ancestors")).toEqual(["'none'"]);
            expect(r.headers.get("X-Frame-Options")).toBe("DENY");
            if (!process.env.NOINDEX)
                expect(r.headers.get("X-Robots-Tag")).toBeNull();
        }
    });

    test("every other page keeps the site policy without blob:", async () => {
        for (const path of ["/privacy", "/tools", "/de/tools"]) {
            const r = await app.request(`http://x${path}`);
            expect(r.headers.get("Content-Security-Policy")).toBe(SITE_CSP);
        }
        expect(cspDirectives(SITE_CSP).get("img-src")).toEqual([
            "'self'",
            "https://www.googletagmanager.com",
            "https://*.clarity.ms",
            "https://c.bing.com",
        ]);
    });

    test("the trailing-slash variants redirect", async () => {
        for (const path of ["/wrapped", "/fr/wrapped"]) {
            const r = await app.request(`http://x${path}/`);
            expect(r.status).toBe(301);
            expect(r.headers.get("Location")).toBe(path);
        }
    });

    test("serves wrapped.js as JavaScript", async () => {
        const r = await app.request("http://x/wrapped.js");
        expect(r.status).toBe(200);
        expect(r.headers.get("Content-Type")).toBe(
            "text/javascript; charset=utf-8",
        );
    });
});

// The meal-partner page (scripts/gen-partner.ts) and its API
// (src/partner-api.ts). An invite link is /partner#invite=<token>, and the
// fragment only survives if the page itself answers a signed-out visit.
describe("partner pages", () => {
    const PATHS = ["/partner", "/de/partner", "/ja/partner"];

    test("serves the page signed out, with no session lookup and no redirect", async () => {
        let checks = 0;
        const h = new Hono();
        h.get(
            "/p",
            createAppPageHandler("de", "/shell.html", {
                requireSession: false,
                readUserId: async () => {
                    checks++;
                    return null;
                },
                readFile: async () => "shell",
            }),
        );
        const r = await h.request("http://x/p");
        expect(r.status).toBe(200);
        expect(await r.text()).toBe("shell");
        const etag = r.headers.get("ETag")!;
        const again = await h.request("http://x/p", {
            headers: { "If-None-Match": etag },
        });
        expect(again.status).toBe(304);
        expect(checks).toBe(0);
    });

    test("every locale's real page: 200 signed out, noindex, no CORS, not frameable", async () => {
        for (const path of PATHS) {
            const r = await app.request(`http://x${path}`, {
                headers: { Origin: "http://localhost:3000" },
            });
            expect({ path, status: r.status }).toEqual({ path, status: 200 });
            expect(r.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
            expect(r.headers.get("Cache-Control")).toBe("private, no-cache");
            expect(r.headers.get("Referrer-Policy")).toBe("same-origin");
            expect(r.headers.get("X-Frame-Options")).toBe("DENY");
            expect(r.headers.get("Content-Security-Policy")).toBe(SITE_CSP);
            expect(r.headers.get("Access-Control-Allow-Origin")).toBeNull();
        }
    });

    test("the trailing-slash variants redirect", async () => {
        for (const path of PATHS) {
            const r = await app.request(`http://x${path}/`);
            expect(r.status).toBe(301);
            expect(r.headers.get("Location")).toBe(path);
        }
    });

    test("serves partner.js as JavaScript", async () => {
        const r = await app.request("http://x/partner.js");
        expect(r.status).toBe(200);
        expect(r.headers.get("Content-Type")).toBe(
            "text/javascript; charset=utf-8",
        );
    });

    test("the API is mounted: signed out, cross-origin, no CORS, and the shutdown gate", async () => {
        const url = "http://x/api/dashboard/partner";
        const read = await app.request(url, {
            headers: { Origin: "http://localhost:3000" },
        });
        expect(read.status).toBe(401);
        expect(read.headers.get("Access-Control-Allow-Origin")).toBeNull();
        expect(await read.json()).toMatchObject({
            ok: false,
            error: "unauthenticated",
        });
        const post = (origin: string) =>
            app.request(`${url}/disconnect`, {
                method: "POST",
                headers: { Origin: origin, "content-type": "application/json" },
                body: "{}",
            });
        const foreign = await post("http://localhost:3000");
        expect(foreign.status).toBe(403);
        expect(foreign.headers.get("Access-Control-Allow-Origin")).toBeNull();
        expect((await post("http://x")).status).toBe(401);
        setShuttingDownForTest(true);
        const down = await app.request(url);
        expect(down.status).toBe(503);
        expect(await down.json()).toMatchObject({
            ok: false,
            error: "unavailable",
        });
    });
});

// The first-party CSS/JS (src/asset-version.ts). Without a Cache-Control of
// their own, DigitalOcean marked them `private` and Cloudflare re-fetched the
// render-blocking styles.css on every navigation.
describe("versioned static assets", () => {
    const hashOf = async (asset: string) =>
        assetHash(await Bun.file(`./public${asset}`).bytes());

    test("each asset at its current ?v= is immutable for a year", async () => {
        for (const asset of Object.keys(VERSIONED_ASSETS)) {
            const v = await hashOf(asset);
            const r = await app.request(`https://x${asset}?v=${v}`);
            expect({ asset, status: r.status }).toEqual({
                asset,
                status: 200,
            });
            expect(r.headers.get("Cache-Control")).toBe(
                "public, max-age=31536000, immutable",
            );
            expect(r.headers.get("ETag")).toBe(`"${v}"`);
            expect(r.headers.get("Content-Type")).toBe(
                VERSIONED_ASSETS[asset as keyof typeof VERSIONED_ASSETS],
            );
            expect(await r.text()).toBe(
                await Bun.file(`./public${asset}`).text(),
            );
            // The site-wide headers still apply.
            expect(r.headers.get("Content-Security-Policy")).toBe(SITE_CSP);
            expect(r.headers.get("X-Content-Type-Options")).toBe("nosniff");
        }
    });

    test("unversioned URLs get the short cache, stale ones are never stored", async () => {
        for (const [url, cc] of [
            ["/styles.css", "public, max-age=300"],
            ["/site.js?v=0123456789", "no-store"],
        ]) {
            const r = await app.request(`https://x${url}`);
            expect(r.status).toBe(200);
            expect(r.headers.get("Cache-Control")).toBe(cc!);
        }
    });

    test("a matching If-None-Match gets a 304", async () => {
        const v = await hashOf("/styles.css");
        const r = await app.request(`https://x/styles.css?v=${v}`, {
            headers: { "If-None-Match": `"${v}"` },
        });
        expect(r.status).toBe(304);
        expect(r.headers.get("ETag")).toBe(`"${v}"`);
        expect(await r.text()).toBe("");
    });
});
