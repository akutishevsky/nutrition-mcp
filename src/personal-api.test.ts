import { afterEach, beforeEach, expect, test } from "bun:test";
import { app } from "./index.js";
import { createPersonalApi } from "./personal-api.js";
import { createPersonalKeyRouter } from "./personal-key-api.js";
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
    const router = createPersonalKeyRouter({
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
    expect(data.metadata.last_four).toBe(data.key.slice(-4));
    const list = await (await router.request(base)).text();
    expect(list).not.toContain(data.key);
    expect(list).not.toContain(issued[0]!);
    expect((await post(body)).status).toBe(409);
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
