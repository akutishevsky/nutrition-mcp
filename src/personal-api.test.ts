import { afterEach, beforeEach, expect, test } from "bun:test";
import { app } from "./index.js";
import { createPersonalApi } from "./personal-api.js";
import { createPersonalKeyRouter } from "./personal-key-api.js";
import { KnownPersonalKeys } from "./known-personal-keys.js";
import { dashboardCsrf } from "./dashboard-auth.js";
import { readDays } from "./personal-days.js";
import { buildPersonalKeysCsv } from "./export.js";
import {
    hashSecret,
    newOpaqueToken,
    PERSONAL_KEY_PREFIX,
} from "./token-hash.js";
import {
    _resetBuckets,
    DASHBOARD_LOOKUP_FAILURE_GLOBAL_LIMIT,
    getBanState,
    reserveDashboardLookup,
} from "./rate-limit.js";

beforeEach(_resetBuckets);
afterEach(_resetBuckets);
const raw = PERSONAL_KEY_PREFIX + newOpaqueToken();
const headers = { Authorization: "Bearer " + raw, "x-real-ip": "192.0.2.4" };
const path = "/api/v1/days";
const url = path + "?start=2026-12-25&end=2026-12-25";
const owner = {
    id: crypto.randomUUID(),
    scope: "days:read",
    user_id: "alice",
    expires_at: "2099-01-01T00:00:00Z",
};
const stamp = { logged_at: "2026-12-24T16:05:00Z" };
function days(alcohol = false) {
    // Only columns used by the production aggregators are populated.
    const db = {
        getProfile: async () => ({
            timezone: "Asia/Shanghai",
            alcohol_tracking_enabled: alcohol,
        }),
        getMealsInRange: async () => [
            { ...stamp, calories: 410, fat_g: 0, alcohol_g: 5 },
            { ...stamp, calories: 90, fat_g: null },
        ],
        getWeightInRange: async () => [
            { ...stamp, weight_g: 71200 },
            { ...stamp, weight_g: 70800 },
        ],
        getWaterInRange: async () => [
            { ...stamp, amount_ml: 300 },
            { ...stamp, amount_ml: 200 },
        ],
        getActivityInRange: async () => [
            { ...stamp, kcal: 180, credit_pct: 100 },
            { ...stamp, kcal: 400, source: "apple_health", credit_pct: 25 },
        ],
        getGoalsSnapshot: async () => ({
            current: {
                daily_calories: 1900,
                weekday_goals: { "6": { daily_calories: 2200 } },
                daily_alcohol_g: 0,
            },
            history: [
                { daily_calories: 1800, effective_at: "2026-12-01T12:00:00Z" },
            ],
        }),
    } as unknown as NonNullable<Parameters<typeof readDays>[3]>;
    return readDays(
        "alice",
        "2026-12-25",
        "2026-12-26",
        db,
        new Date("2026-12-26T01:00:00Z"),
    );
}

test("local dates, missing values, history, weekday overrides and counted activity agree with the dashboard", async () => {
    const { days: rows } = await days();
    expect(rows[0]).toMatchObject({
        date: "2026-12-25",
        calories_kcal: 500,
        weight_kg: 70.8,
        water_ml: 500,
        active_calories_kcal: 400,
        fat_g: 0,
        protein_g: null,
        goals: { calories_kcal: 1800 },
    });
    expect(rows[1]).toMatchObject({
        date: "2026-12-26",
        calories_kcal: null,
        weight_kg: null,
        water_ml: null,
        active_calories_kcal: null,
        goals: { calories_kcal: 2200 },
    });
    expect(JSON.stringify(rows)).not.toContain("alcohol");
    const enabled = await days(true);
    expect(enabled.days[0]).toMatchObject({
        alcohol_g: 5,
        goals: { alcohol_g: null },
    });
    expect(enabled.days[1]?.alcohol_g).toBeNull();
    expect(enabled.days[1]?.goals.alcohol_g).toBe(0);
});

function fixture() {
    const reads: string[][] = [];
    const touches: string[] = [];
    const key = { ...owner };
    const router = createPersonalApi({
        keys: {
            lookup: async (hash) => (hash === hashSecret(raw) ? key : null),
            touch: async (k) => {
                touches.push(k.id);
                return "ok";
            },
        },
        read: async (user, start, end) => {
            reads.push([user, start, end]);
            const result = await days();
            return { ...result, days: result.days.slice(0, 1) };
        },
    });
    return {
        key,
        reads,
        touches,
        get: (target = url) => router.request(target, { headers }),
    };
}

test("only the key owner is read and only successful reads renew it", async () => {
    const f = fixture();
    const r = await f.get();
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toContain("no-store");
    expect(f.reads).toEqual([["alice", "2026-12-25", "2026-12-25"]]);
    expect(f.touches).toEqual([owner.id]);
    for (const q of [
        "",
        "?start=2026-02-29&end=2026-03-01",
        "?start=2026-01-01&end=2026-02-01",
        "?start=2026-02-01&end=2026-01-01",
        "?start=2026-12-25&end=2026-12-25&user_id=bob",
        "?start=2026-01-01&start=2026-01-02&end=2026-01-03",
    ]) {
        expect((await f.get(path + q)).status).toBe(400);
    }
    f.key.scope = "other:read";
    expect((await f.get()).status).toBe(403);
    f.key.expires_at = "2000-01-01T00:00:00Z";
    expect(await (await f.get()).json()).toMatchObject({
        error: "key_expired",
    });
    expect(f.touches).toHaveLength(1);
    expect(f.reads).toHaveLength(1);
});

test("31 days accepted, rate limit shared by owner, not dashboard or MCP", async () => {
    const f = fixture();
    for (let i = 0; i < 30; i++)
        expect(
            (await f.get(path + "?start=2026-01-01&end=2026-01-31")).status,
        ).toBe(200);
    const another = fixture();
    another.key.id = crypto.randomUUID();
    const r = await another.get();
    expect(r.status).toBe(429);
    expect(r.headers.has("retry-after")).toBe(true);
    expect(another.touches).toHaveLength(0);
    another.key.user_id = "bob";
    expect((await another.get()).status).toBe(200);
});

test("failures never trigger a shared auth ban and unavailable storage refunds reservations", async () => {
    const unavailable = createPersonalApi({
        keys: {
            async lookup() {
                throw new Error("offline");
            },
            async touch() {
                throw new Error("unexpected");
            },
        },
    });
    for (let i = 0; i < 31; i++)
        expect((await unavailable.request(url, { headers })).status).toBe(503);
    const f = fixture();
    f.key.expires_at = "2000-01-01T00:00:00Z";
    for (let i = 0; i < 30; i++) expect((await f.get()).status).toBe(401);
    expect((await f.get()).status).toBe(429);
    expect(reserveDashboardLookup(headers["x-real-ip"]).allowed).toBe(true);
    expect(getBanState(headers["x-real-ip"]).banned).toBe(false);
});

test("a concurrent revocation or failed renewal withholds the result", async () => {
    for (const status of ["invalid_key", "key_expired", "offline"] as const) {
        const api = createPersonalApi({
            keys: {
                lookup: async () => owner,
                touch: async () => {
                    if (status === "offline") throw new Error("offline");
                    return status;
                },
            },
            read: async () => days(true),
        });
        const r = await api.request(url, { headers });
        expect(r.status).toBe(status === "offline" ? 503 : 401);
        expect(await r.text()).not.toContain("calories_kcal");
    }
});

// An API over `valid` keys, called with any key from any address.
function lookupFixture() {
    const valid = new Set<string>();
    const lookups: string[] = [];
    const known = new KnownPersonalKeys();
    const api = createPersonalApi({
        known,
        keys: {
            lookup: async (hash) => {
                lookups.push(hash);
                return valid.has(hash) ? { ...owner, user_id: hash } : null;
            },
            touch: async () => "ok",
        },
        read: async () => {
            const result = await days();
            return { ...result, days: result.days.slice(0, 1) };
        },
    });
    const newKey = () => PERSONAL_KEY_PREFIX + newOpaqueToken();
    const get = async (ip: string, authorization?: string) =>
        (
            await api.request(url, {
                headers: {
                    "do-connecting-ip": ip,
                    ...(authorization ? { authorization } : {}),
                },
            })
        ).status;
    // Unknown keys from many addresses, until the process-wide budget is spent.
    const spendGlobalBudget = async () => {
        for (let i = 0; i < DASHBOARD_LOOKUP_FAILURE_GLOBAL_LIMIT; i++)
            expect(
                await get(`198.51.100.${i % 100}`, "Bearer " + newKey()),
            ).toBe(401);
    };
    return { valid, lookups, known, newKey, get, spendGlobalBudget };
}

test("requests without a well-formed key spend no lookup and no budget", async () => {
    const f = lookupFixture();
    const key = f.newKey();
    f.valid.add(hashSecret(key));
    const malformed = [
        undefined,
        "Bearer",
        "Bearer oauth",
        "Basic " + key,
        "Bearer " + key + "x",
        "Bearer " + key.slice(0, -1),
    ];
    for (let i = 0; i <= DASHBOARD_LOOKUP_FAILURE_GLOBAL_LIMIT; i++)
        expect(
            await f.get("203.0.113.7", malformed[i % malformed.length]),
        ).toBe(401);
    expect(f.lookups).toEqual([]);
    // Neither the same address nor the process is throttled.
    expect(await f.get("203.0.113.7", "Bearer " + key)).toBe(200);
});

test("a known key keeps working while failed lookups are throttled, until it is revoked", async () => {
    const f = lookupFixture();
    const [used, unused] = [f.newKey(), f.newKey()];
    f.valid.add(hashSecret(used)).add(hashSecret(unused));
    expect(await f.get("203.0.113.7", "Bearer " + used)).toBe(200);
    await f.spendGlobalBudget();

    // Unknown keys are refused before any read, a valid one included.
    const before = f.lookups.length;
    expect(await f.get("203.0.113.8", "Bearer " + f.newKey())).toBe(429);
    expect(await f.get("203.0.113.8", "Bearer " + unused)).toBe(429);
    expect(f.lookups).toHaveLength(before);

    // The known key passes from any address, and each request reads the row.
    expect(await f.get("203.0.113.7", "Bearer " + used)).toBe(200);
    expect(await f.get("203.0.113.9", "Bearer " + used)).toBe(200);
    expect(f.lookups).toHaveLength(before + 2);

    // A revoked key is refused at once, then costs no more reads.
    f.valid.delete(hashSecret(used));
    expect(await f.get("203.0.113.7", "Bearer " + used)).toBe(401);
    expect(await f.get("203.0.113.7", "Bearer " + used)).toBe(429);
    expect(f.lookups).toHaveLength(before + 3);
});

test("known keys are capped, oldest first, and forgotten on request", () => {
    const known = new KnownPersonalKeys(2);
    known.remember("a");
    known.remember("b");
    known.remember("a");
    known.remember("c");
    expect(["a", "b", "c"].map((h) => known.has(h))).toEqual([
        true,
        false,
        true,
    ]);
    known.forget("a");
    expect(known.has("a")).toBe(false);

    // Seeing a key again evicts nothing.
    const again = new KnownPersonalKeys(2);
    for (const hash of ["a", "b", "b"]) again.remember(hash);
    expect(again.has("a")).toBe(true);
});

test("a parallel burst with one known key makes a bounded number of lookups", async () => {
    for (const revoked of [false, true]) {
        _resetBuckets();
        const f = lookupFixture();
        const key = f.newKey();
        f.valid.add(hashSecret(key));
        expect(await f.get("203.0.113.7", "Bearer " + key)).toBe(200);
        if (revoked) f.valid.clear();

        const before = f.lookups.length;
        const statuses = await Promise.all(
            Array.from({ length: 200 }, () =>
                f.get("203.0.113.7", "Bearer " + key),
            ),
        );
        // 30 reserved for the address, then 30 of the key's own.
        expect(f.lookups.length - before).toBe(60);
        expect(statuses.filter((s) => s === 429).length).toBeGreaterThanOrEqual(
            140,
        );
    }
});

test("slow valid reads hold no lookup budget", async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let started = 0;
    let allStarted = () => {};
    const thirtyStarted = new Promise<void>(
        (resolve) => (allStarted = resolve),
    );
    const api = createPersonalApi({
        known: new KnownPersonalKeys(),
        keys: {
            lookup: async (hash) => ({ ...owner, user_id: hash }),
            touch: async () => "ok",
        },
        read: async () => {
            if (++started === 30) allStarted();
            await gate;
            const result = await days();
            return { ...result, days: result.days.slice(0, 1) };
        },
    });
    const get = async () =>
        (
            await api.request(url, {
                headers: {
                    ...headers,
                    Authorization:
                        "Bearer " + PERSONAL_KEY_PREFIX + newOpaqueToken(),
                },
            })
        ).status;
    const slow = Array.from({ length: 30 }, get);
    await thirtyStarted;
    const next = get();
    release();
    expect(await next).toBe(200);
    expect(await Promise.all(slow)).toEqual(Array(30).fill(200));
});

test("a key created here works at once while lookups are throttled", async () => {
    // No `known` injected: both routers must share the process's own set.
    let created = "";
    const cookie = "nmds_" + newOpaqueToken();
    const router = createPersonalKeyRouter({
        session: async (c, next) => {
            c.set("dashboardUserId", "alice");
            await next();
        },
        keys: {
            list: async () => [],
            create: async (_user, name, hash, last_four) => {
                created = hash;
                return {
                    id: owner.id,
                    name,
                    last_four,
                    scope: owner.scope,
                    created_at: stamp.logged_at,
                    last_used_at: null,
                    expires_at: owner.expires_at,
                };
            },
            revoke: async () => false,
        },
    });
    const api = createPersonalApi({
        keys: {
            lookup: async (hash) => (hash === created ? owner : null),
            touch: async () => "ok",
        },
        read: async () => {
            const result = await days();
            return { ...result, days: result.days.slice(0, 1) };
        },
    });
    const get = async (key: string) =>
        (
            await api.request(url, {
                headers: { ...headers, Authorization: "Bearer " + key },
            })
        ).status;
    const unknown = () => PERSONAL_KEY_PREFIX + newOpaqueToken();
    for (let i = 0; i < 30; i++) expect(await get(unknown())).toBe(401);
    expect(await get(unknown())).toBe(429);

    const r = await router.request("/api/dashboard/api-keys", {
        method: "POST",
        headers: {
            cookie: "nm_dash=" + cookie,
            origin: "http://localhost",
            "content-type": "application/json",
        },
        body: JSON.stringify({ name: "Widget", csrf: dashboardCsrf(cookie) }),
    });
    expect(r.status).toBe(201);
    expect(await get(((await r.json()) as { key: string }).key)).toBe(200);
});

const base = "/api/dashboard/api-keys";
test("only the days query appears in OpenAPI; CORS and other credentials stay out", async () => {
    const spec = JSON.parse(
        await (await app.request("/api/v1/openapi.json")).text(),
    );
    expect(spec.openapi).toBe("3.1.0");
    expect(Object.keys(spec.paths)).toEqual([path]);
    expect(Object.keys(spec.paths[path])).toEqual(["get"]);
    expect(spec.paths[path].get.security).toEqual([{ PersonalKey: [] }]);
    expect(spec.paths[path].get["x-required-scope"]).toBe("days:read");
    expect(JSON.stringify(spec)).not.toContain(base);
    expect(spec.components.schemas.DailyGoalsWithAlcohol.required).toContain(
        "alcohol_g",
    );
    for (const target of [path, base, "/api/v1/openapi.json"]) {
        const r = await app.request(target, {
            method: "OPTIONS",
            headers: {
                origin: "https://other.test",
                "Access-Control-Request-Method": "GET",
            },
        });
        expect(r.headers.has("access-control-allow-origin")).toBe(false);
    }
    for (const authorization of [
        "",
        "Bearer oauth",
        "Bearer nmds_" + newOpaqueToken(),
    ]) {
        expect(
            (await app.request(url, { headers: { authorization } })).status,
        ).toBe(401);
    }
    expect((await app.request(base, { headers })).status).toBe(401);
    for (let i = 0; i < 12; i++)
        expect(
            (await app.request("/mcp", { method: "POST", headers })).status,
        ).toBe(401);
    expect(getBanState(headers["x-real-ip"]).banned).toBe(false);
});

test("same-origin session + CSRF required; only the server creates the secret", async () => {
    const cookie = "nmds_" + newOpaqueToken();
    const csrf = dashboardCsrf(cookie);
    const issued: string[] = [];
    const metadata = {
        id: owner.id,
        name: "Widget",
        scope: owner.scope,
        created_at: new Date().toISOString(),
        expires_at: owner.expires_at,
        last_four: "abcd",
        last_used_at: null,
    };
    const known = new KnownPersonalKeys();
    const router = createPersonalKeyRouter({
        known,
        session: async (c, next) => {
            c.set("dashboardUserId", "alice");
            await next();
        },
        keys: {
            list: async () => [metadata],
            create: async (user, name, hash, last) => {
                issued.push(hash);
                return issued.length === 1
                    ? { ...metadata, name, last_four: last }
                    : null;
            },
            revoke: async (user, id) => user === "alice" && id === owner.id,
        },
    });
    const post = (fields: object, origin = "http://localhost", target = base) =>
        router.request(target, {
            method: "POST",
            headers: {
                cookie: "nm_dash=" + cookie,
                origin,
                "content-type": "application/json",
            },
            body: JSON.stringify(fields),
        });
    const body = { name: "Widget", csrf };
    expect((await post(body, "https://other.test")).status).toBe(403);
    expect((await post({ ...body, csrf: "bad" })).status).toBe(403);
    for (const extra of [
        { key: "mine" },
        { user_id: "bob" },
        { scope: "write" },
        { name: "  " },
    ]) {
        expect((await post({ ...body, ...extra })).status).toBe(400);
    }
    const r = await post(body);
    expect(r.status).toBe(201);
    const data = (await r.json()) as {
        key: string;
        metadata: { last_four: string };
    };
    expect(data.key).toMatch(/^nmpk_[\w-]{43}$/);
    expect(issued).toEqual([hashSecret(data.key)]);
    expect(known.has(issued[0]!)).toBe(true);
    expect(data.metadata.last_four).toBe(data.key.slice(-4));
    const list = await (await router.request(base)).text();
    expect(list).not.toContain(data.key);
    expect(list).not.toContain(issued[0]!);
    expect((await post(body)).status).toBe(409);
    expect(known.has(issued[1]!)).toBe(false);
    const target = base + "/" + owner.id + "/revoke";
    expect((await post({}, undefined, target)).status).toBe(403);
    expect((await post({ csrf }, undefined, target)).status).toBe(200);
    expect(
        (
            await post(
                { csrf },
                undefined,
                base + "/" + crypto.randomUUID() + "/revoke",
            )
        ).status,
    ).toBe(404);
});

test("key export is an explicit metadata allowlist, with CSV formula protection", () => {
    const row = {
        ...owner,
        name: "=1+2",
        created_at: new Date().toISOString(),
        last_used_at: null,
        token_hash: "secret-hash",
        last_four: "tail",
    };
    const csv = buildPersonalKeysCsv([row], "UTC");
    expect(csv).toContain("'=1+2,days:read");
    expect(csv).not.toMatch(/secret-hash|tail|alice|token_hash/);
});
