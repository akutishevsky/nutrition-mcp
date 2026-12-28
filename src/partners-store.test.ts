import { readFileSync } from "node:fs";
import {
    test,
    expect,
    describe,
    beforeAll,
    afterAll,
    beforeEach,
    spyOn,
} from "bun:test";
import {
    AlreadyPairedError,
    NoPartnerError,
    PARTNER_INVITE_TTL_MS,
    PartnerPlannedMealLimitError,
    PlannedMealLimitError,
    acceptPartnerInvite,
    cancelPartnerInvite,
    cleanPartnerName,
    createPartnerInvite,
    createPartnerPlannedMeals,
    deleteAllUserData,
    deleteExpiredPartnerInvites,
    deletePartnerPlannedMeal,
    disconnectPartner,
    getPartner,
    getPartnerInvite,
    getPartnerMealPlan,
    getPartnerTimezone,
    getPlannedMeal,
    markPartnerSeen,
    previewPartnerInvite,
    renamePartner,
} from "./supabase.js";
import { tokenCache } from "./token-cache.js";
import type { MealItemValues } from "./meal-items.js";
import { hashSecret } from "./token-hash.js";

// The partner store against an in-memory PostgREST stand-in on a stubbed
// global fetch (no mock.module; see CLAUDE.md). Tables answer the filters
// these functions send. The rpcs are canned replies: what the SQL in
// supabase/migrations/20261219120000_meal_partners.sql does is not under test
// here, only what is sent to it and how its answers are read.

const ME = "11111111-1111-4111-8111-111111111111";
const THEM = "22222222-2222-4222-8222-222222222222";
const THIRD = "33333333-3333-4333-8333-333333333333";
const PLAN = "00000000-0000-4000-8000-0000000000a1";
const PLAN_2 = "00000000-0000-4000-8000-0000000000a2";
const SAVED = "00000000-0000-4000-8000-0000000000b1";

type Row = Record<string, unknown>;

let tables: Record<string, Row[]> = {};
let calls: string[] = [];
let selects: Record<string, string[]> = {};
let rpcArgs: Record<string, Row> = {};
let rpcReplies: Record<string, { status?: number; body: unknown }> = {};
/** Runs when planned_meals is read: a disconnect landing mid-read. */
let onPlannedRead: (() => void) | null = null;

function json(
    body: unknown,
    status = 200,
    headers: Record<string, string> = {},
) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json", ...headers },
    });
}

const RESERVED = new Set([
    "select",
    "order",
    "offset",
    "limit",
    "on_conflict",
    "columns",
]);

function matches(row: Row, column: string, raw: string): boolean {
    const value = row[column];
    if (raw === "is.null") return value == null;
    if (raw.startsWith("eq.")) return String(value) === raw.slice(3);
    if (raw.startsWith("in.("))
        return raw.slice(4, -1).split(",").includes(String(value));
    if (raw.startsWith("gte.")) return String(value) >= raw.slice(4);
    if (raw.startsWith("gt.")) return String(value) > raw.slice(3);
    if (raw.startsWith("lt.")) return String(value) < raw.slice(3);
    throw new Error(`partners stub refused a filter: ${column}=${raw}`);
}

/** The rows a read found: one object when the client asked for one (406 unless
 *  exactly one matched), otherwise the list with its range. */
function readReply(hit: Row[], accept: string): Response {
    if (accept.includes("object+json"))
        return hit.length === 1
            ? json(hit[0])
            : json({ code: "PGRST116", message: "no rows" }, 406);
    return json(hit, 200, {
        "content-range": hit.length
            ? `0-${hit.length - 1}/${hit.length}`
            : "*/0",
    });
}

async function fakeSupabase(
    input: string | URL | Request,
    init?: RequestInit,
): Promise<Response> {
    const req =
        input instanceof Request
            ? new Request(input, init)
            : new Request(input.toString(), init);
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/rest/v1/")) {
        calls.push(`${req.method} ${url.pathname}`);
        return json(url.pathname.startsWith("/storage/") ? [] : {});
    }
    const table = url.pathname.slice("/rest/v1/".length);
    if (table.startsWith("rpc/")) {
        const name = table.slice(4);
        calls.push(`rpc ${name}`);
        rpcArgs[name] = (await req.json()) as Row;
        const reply = rpcReplies[name] ?? { body: null };
        return json(reply.body, reply.status ?? 200);
    }
    calls.push(`${req.method} ${table}`);
    const rows = (tables[table] ??= []);
    if (req.method === "POST") {
        const body = (await req.json()) as Row;
        const key = url.searchParams.get("on_conflict");
        if (!key) throw new Error("partners stub expects only upserts");
        tables[table] = [...rows.filter((r) => r[key] !== body[key]), body];
        return json(null, 201);
    }
    const hit = rows.filter((row) =>
        [...url.searchParams].every(
            ([k, raw]) => RESERVED.has(k) || matches(row, k, raw),
        ),
    );
    if (req.method === "PATCH") {
        const body = (await req.json()) as Row;
        for (const row of hit) Object.assign(row, body);
        return json(hit);
    }
    if (req.method === "DELETE") {
        tables[table] = rows.filter((r) => !hit.includes(r));
        return json([], 200, { "content-range": `*/${hit.length}` });
    }
    (selects[table] ??= []).push(url.searchParams.get("select") ?? "");
    if (table === "planned_meals") onPlannedRead?.();
    return readReply(hit, req.headers.get("accept") ?? "");
}

const envBefore = {
    url: process.env.SUPABASE_URL,
    key: process.env.SUPABASE_SECRET_KEY,
};
let fetchSpy: ReturnType<typeof spyOn>;

beforeAll(() => {
    process.env.SUPABASE_URL ??= "http://supabase.test";
    process.env.SUPABASE_SECRET_KEY ??= "test-key";
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
        fakeSupabase as typeof fetch,
    );
});

afterAll(() => {
    fetchSpy.mockRestore();
    if (envBefore.url === undefined) delete process.env.SUPABASE_URL;
    if (envBefore.key === undefined) delete process.env.SUPABASE_SECRET_KEY;
});

beforeEach(() => {
    tables = {};
    calls = [];
    selects = {};
    rpcArgs = {};
    rpcReplies = {};
    onPlannedRead = null;
});

const inHours = (h: number) =>
    new Date(Date.now() + h * 3_600_000).toISOString();

function pair(a = ME, b = THEM, seenAt: string | null = null) {
    const created_at = "2026-12-01T10:00:00.000Z";
    (tables.partner_links ??= []).push(
        {
            user_id: a,
            partner_id: b,
            partner_name: "Sam",
            created_at,
            seen_at: seenAt,
        },
        {
            user_id: b,
            partner_id: a,
            partner_name: "Alex",
            created_at,
            seen_at: created_at,
        },
    );
}

function invite(token: string, inviter: string, expiresAt = inHours(5)) {
    (tables.partner_invites ??= []).push({
        inviter_id: inviter,
        token_hash: hashSecret(token),
        inviter_name: "Sam",
        expires_at: expiresAt,
    });
}

/** A planned_meals row with a value in every column, private ones included. */
function planRow(over: Row = {}): Row {
    return {
        id: PLAN,
        user_id: THEM,
        planned_for: "2026-12-20T12:00:00.000Z",
        meal_type: "lunch",
        description: "Soup",
        calories: 400,
        protein_g: 20,
        carbs_g: 50,
        fat_g: 10,
        fiber_g: 8,
        notes: "PRIVATE NOTE",
        saved_meal_id: SAVED,
        planned_by: null,
        nutrient_sources: null,
        source_detail: null,
        created_at: "2026-12-01T00:00:00.000Z",
        updated_at: "2026-12-01T00:00:00.000Z",
        ...over,
    };
}

const ITEM: MealItemValues = {
    position: 1,
    name: "lentils",
    amount: 100,
    unit: "g",
    calories: 400,
    protein_g: 20,
    carbs_g: 50,
    fat_g: 10,
    saturated_fat_g: null,
    trans_fat_g: null,
    fiber_g: 8,
    sugar_g: null,
    added_sugar_g: null,
    alcohol_g: null,
    caffeine_mg: null,
};

describe("cleanPartnerName", () => {
    test("trims, collapses whitespace to one line and composes to NFC", () => {
        expect(cleanPartnerName("  Sam \n\t  Lee ")).toBe("Sam Lee");
        expect(cleanPartnerName("Zoe\u0308")).toBe("Zo\u00eb");
        expect(cleanPartnerName("Оленка")).toBe("Оленка");
    });

    test("strips control, bidi and zero-width characters", () => {
        expect(cleanPartnerName("S\u0000a\u001bm\u007f")).toBe("Sam");
        expect(cleanPartnerName("\u202eSam\u2066\u200b\ufeff\u00ad")).toBe(
            "Sam",
        );
        expect(cleanPartnerName("a \u0000 b")).toBe("a b");
        expect(cleanPartnerName("Sam\ud800")).toBe("Sam");
    });

    test("is null for nothing visible, and for a non-string", () => {
        for (const raw of [
            "",
            "   ",
            "\u200b\u200d",
            "\u3164",
            "\u2800",
            "\ufe0f",
            undefined,
            null,
            7,
        ])
            expect(cleanPartnerName(raw)).toBeNull();
    });

    test("allows 40 code points, not 41", () => {
        expect(cleanPartnerName("x".repeat(40))).toBe("x".repeat(40));
        expect(cleanPartnerName("x".repeat(41))).toBeNull();
        // Two UTF-16 units each, one character as Postgres counts them.
        expect(cleanPartnerName("🥕".repeat(40))).toBe("🥕".repeat(40));
        // Measured after cleaning.
        expect(cleanPartnerName(`${"x".repeat(40)}\u200b  `)).toBe(
            "x".repeat(40),
        );
    });
});

describe("pairing", () => {
    test("getPartner reads the user's own row and is never cached", async () => {
        expect(await getPartner(ME)).toBeNull();
        pair();
        expect(await getPartner(ME)).toEqual({
            partnerId: THEM,
            name: "Sam",
            since: "2026-12-01T10:00:00.000Z",
            seen: false,
        });
        expect((await getPartner(THEM))?.name).toBe("Alex");
        tables.partner_links = [];
        expect(await getPartner(ME)).toBeNull();
    });

    test("markPartnerSeen stamps once, and only the user's own row", async () => {
        pair();
        tables.partner_links![1]!.seen_at = null;
        await markPartnerSeen(ME);
        const stamped = tables.partner_links![0]!.seen_at;
        expect(stamped).toBeString();
        expect(tables.partner_links![1]!.seen_at).toBeNull();
        tables.partner_links![0]!.seen_at = "2026-12-02T00:00:00.000Z";
        await markPartnerSeen(ME);
        expect(tables.partner_links![0]!.seen_at).toBe(
            "2026-12-02T00:00:00.000Z",
        );
    });

    test("rename and disconnect name the pairing as it was read", async () => {
        // Microseconds: a Date round trip would lose them and match nothing.
        const since = "2026-12-19T10:00:00.123456+00:00";
        for (const status of ["ok", "none", "changed"] as const) {
            rpcReplies.rename_partner = { body: status };
            rpcReplies.disconnect_partner = { body: status };
            expect(await renamePartner(ME, "  Jo ", since)).toBe(status);
            expect(await disconnectPartner(ME, since)).toBe(status);
        }
        expect(rpcArgs.rename_partner).toEqual({
            p_user_id: ME,
            p_since: since,
            p_name: "Jo",
        });
        expect(rpcArgs.disconnect_partner).toEqual({
            p_user_id: ME,
            p_since: since,
        });
        // Nothing is read or written outside the rpcs' lock.
        expect(calls.every((c) => c.startsWith("rpc "))).toBe(true);
        await expect(renamePartner(ME, "\u200b", since)).rejects.toThrow(
            "Invalid partner name",
        );
    });

    test("a since that is no timestamp is another pairing's, any other failure throws", async () => {
        for (const [code, status] of [
            ["22007", 400],
            ["22023", 400],
        ] as const) {
            const reply = { status, body: { code, message: "bad input" } };
            rpcReplies = { rename_partner: reply, disconnect_partner: reply };
            expect(await renamePartner(ME, "Jo", "nope")).toBe("changed");
            expect(await disconnectPartner(ME, "nope")).toBe("changed");
        }
        const boom = { status: 500, body: { code: "XX000", message: "boom" } };
        rpcReplies = { rename_partner: boom, disconnect_partner: boom };
        await expect(renamePartner(ME, "Jo", "x")).rejects.toThrow(
            "Failed to rename partner: boom",
        );
        await expect(disconnectPartner(ME, null)).rejects.toThrow(
            "Failed to disconnect partner: boom",
        );
        rpcReplies = {};
        await expect(disconnectPartner(ME, null)).rejects.toThrow(
            "unexpected status",
        );
    });
});

describe("invites", () => {
    test("creating sends only the token's hash, for 24 hours, in one rpc", async () => {
        rpcReplies.create_partner_invite = { body: "ok" };
        const before = Date.now();
        const first = await createPartnerInvite(ME, "Alex");
        const second = await createPartnerInvite(ME, " Alex ");
        expect(second.token).not.toBe(first.token);
        // No read of the pairing first: the rpc checks it under a lock.
        expect(calls).toEqual([
            "rpc create_partner_invite",
            "rpc create_partner_invite",
        ]);
        expect(rpcArgs.create_partner_invite).toEqual({
            p_user_id: ME,
            p_token_hash: hashSecret(second.token),
            p_name: "Alex",
            p_expires_at: second.expiresAt,
        });
        const ttl = Date.parse(second.expiresAt) - before;
        expect(ttl).toBeGreaterThanOrEqual(PARTNER_INVITE_TTL_MS);
        expect(ttl).toBeLessThan(PARTNER_INVITE_TTL_MS + 60_000);
    });

    test("creating is refused to someone paired, and a strange answer is no invite", async () => {
        rpcReplies.create_partner_invite = { body: "already_paired" };
        await expect(createPartnerInvite(ME, "Alex")).rejects.toBeInstanceOf(
            AlreadyPairedError,
        );
        rpcReplies = {};
        await expect(createPartnerInvite(ME, "Alex")).rejects.toThrow(
            "unexpected status",
        );
    });

    test("getPartnerInvite shows live ones only, and cancel removes it", async () => {
        invite("old", ME, inHours(-1));
        expect(await getPartnerInvite(ME)).toBeNull();
        invite("theirs", THEM);
        await cancelPartnerInvite(ME);
        expect(tables.partner_invites!.map((r) => r.inviter_id)).toEqual([
            THEM,
        ]);
    });

    test("preview tells ok, own and already_paired apart", async () => {
        invite("t", THEM);
        expect(await previewPartnerInvite("t", ME)).toEqual({
            status: "ok",
            inviterName: "Sam",
            expiresAt: tables.partner_invites![0]!.expires_at as string,
        });
        expect(await previewPartnerInvite("t", THEM)).toEqual({
            status: "own",
        });
        pair(ME, THIRD);
        expect(await previewPartnerInvite("t", ME)).toEqual({
            status: "already_paired",
        });
    });

    test("expired, unknown and an inviter who has paired all read as invalid", async () => {
        invite("expired", THIRD, inHours(-1));
        invite("t", THEM);
        pair(THEM, THIRD);
        for (const token of ["expired", "nope", "t"])
            expect(await previewPartnerInvite(token, ME)).toEqual({
                status: "invalid",
            });
    });

    test("accept sends the hash, never the token, and returns the status", async () => {
        for (const status of [
            "ok",
            "invalid",
            "own",
            "already_paired",
        ] as const) {
            rpcReplies.accept_partner_invite = { body: status };
            expect(await acceptPartnerInvite("t", ME, " Alex ")).toBe(status);
        }
        expect(rpcArgs.accept_partner_invite).toEqual({
            p_token_hash: hashSecret("t"),
            p_user_id: ME,
            p_name: "Alex",
        });
        rpcReplies.accept_partner_invite = { body: "surprise" };
        await expect(acceptPartnerInvite("t", ME, "Alex")).rejects.toThrow(
            "unexpected status",
        );
    });

    test("the sweep deletes expired invites and counts them", async () => {
        invite("old", ME, inHours(-1));
        invite("live", THEM);
        expect(
            await deleteExpiredPartnerInvites(new Date().toISOString()),
        ).toBe(1);
        expect(tables.partner_invites!.map((r) => r.inviter_id)).toEqual([
            THEM,
        ]);
    });
});

describe("getPartnerMealPlan", () => {
    beforeEach(() => {
        tables.profiles = [
            { user_id: ME, timezone: "America/New_York" },
            { user_id: THEM, timezone: "Asia/Tokyo" },
        ];
        tables.nutrition_goals = [
            {
                user_id: THEM,
                daily_calories: 2100,
                // One column holds every goal; only the shared four may leave.
                weekday_goals: {
                    "1": { daily_alcohol_g: 0, daily_sodium_mg: 3000 },
                    "6": {
                        daily_calories: 2500,
                        daily_carbs_g: 300,
                        daily_alcohol_g: 28,
                    },
                },
                daily_protein_g: 120,
                daily_carbs_g: 200,
                daily_fat_g: 70,
                daily_alcohol_g: 14,
                target_weight_g: 61000,
            },
        ];
    });

    test("without a partner reads nothing but the pairing", async () => {
        expect(
            await getPartnerMealPlan(ME, "2026-12-20", "2026-12-20"),
        ).toBeNull();
        expect(calls).toEqual(["GET partner_links"]);
        expect(await getPartnerTimezone(ME)).toBeNull();
    });

    test("returns only the shared fields, with days in the partner's timezone", async () => {
        pair();
        tables.planned_meals = [
            planRow({ planned_by: ME }),
            // 16:00 UTC is already the 21st in Tokyo; 15:30 UTC on the 19th
            // is the 20th there.
            planRow({
                id: PLAN_2,
                planned_for: "2026-12-20T16:00:00.000Z",
            }),
            planRow({
                id: "00000000-0000-4000-8000-0000000000a3",
                planned_for: "2026-12-19T15:30:00.000Z",
            }),
            planRow({
                id: "00000000-0000-4000-8000-0000000000a4",
                user_id: ME,
            }),
        ];
        tables.planned_meal_items = [
            {
                ...ITEM,
                id: "i1",
                planned_meal_id: PLAN,
                user_id: THEM,
                nutrient_sources: null,
                source_detail: null,
            },
        ];
        const plan = (await getPartnerMealPlan(
            ME,
            "2026-12-20",
            "2026-12-20",
        ))!;
        expect([plan.tz, plan.tz_saved]).toEqual(["Asia/Tokyo", true]);
        expect(await getPartnerTimezone(ME)).toEqual({
            tz: "Asia/Tokyo",
            saved: true,
        });
        expect(plan.partner.name).toBe("Sam");
        expect(plan.goals).toEqual({
            daily_calories: 2100,
            weekday_goals: {
                "6": { daily_calories: 2500, daily_carbs_g: 300 },
            },
            daily_protein_g: 120,
            daily_carbs_g: 200,
            daily_fat_g: 70,
        });
        // The other goals are not even read.
        expect(selects.nutrition_goals!.join()).not.toMatch(
            /alcohol|weight|\*/,
        );
        expect(
            plan.planned.map((p) => [p.id.slice(-2), p.added_by_me]),
        ).toEqual([
            ["a1", true],
            ["a3", false],
        ]);
        const nutrientKeys = [
            "added_sugar_g",
            "alcohol_g",
            "caffeine_mg",
            "calories",
            "carbs_g",
            "fat_g",
            "fiber_g",
            "protein_g",
            "saturated_fat_g",
            "sodium_mg",
            "sugar_g",
            "trans_fat_g",
        ];
        expect(Object.keys(plan.planned[0]!).sort()).toEqual(
            [
                ...nutrientKeys,
                "added_by_me",
                "description",
                "id",
                "items",
                "meal_type",
                "planned_for",
            ].sort(),
        );
        expect(Object.keys(plan.planned[0]!.items[0]!).sort()).toEqual(
            [...nutrientKeys, "amount", "name", "position", "unit"].sort(),
        );
        expect(JSON.stringify(plan)).not.toContain("PRIVATE NOTE");
        // Nothing logged is ever touched.
        expect(calls).not.toContain("GET meals");
    });

    test("says whether the timezone is one the partner saved", async () => {
        pair();
        for (const [profiles, saved] of [
            [[], false],
            [[{ user_id: THEM, timezone: null }], false],
            // Chosen, not a fallback.
            [[{ user_id: THEM, timezone: "UTC" }], true],
        ] as const) {
            tables.profiles = [...profiles];
            expect(await getPartnerTimezone(ME)).toEqual({ tz: "UTC", saved });
            expect(
                await getPartnerMealPlan(ME, "2026-12-20", "2026-12-20"),
            ).toMatchObject({ tz: "UTC", tz_saved: saved });
        }
    });

    test("no goals row reads as null goals", async () => {
        pair();
        tables.nutrition_goals = [];
        const plan = await getPartnerMealPlan(ME, "2026-12-20", "2026-12-20");
        expect(plan?.goals).toBeNull();
        expect(plan?.planned).toEqual([]);
    });

    test("a disconnect while it reads returns nothing", async () => {
        pair();
        tables.planned_meals = [planRow()];
        onPlannedRead = () => {
            tables.partner_links = [];
        };
        expect(
            await getPartnerMealPlan(ME, "2026-12-20", "2026-12-20"),
        ).toBeNull();
    });
});

describe("planning onto the partner's plan", () => {
    const draft = (over: Row = {}) => ({
        meal: {
            planned_for: "2026-12-20T12:00:00.000Z",
            meal_type: "lunch" as const,
            description: "Soup",
            calories: 399.6,
            notes: "mine only",
            saved_meal_id: SAVED,
            ...over,
        },
        items: [ITEM],
    });

    test("sends both plans in one rpc, without notes or saved meal for the partner", async () => {
        rpcReplies.insert_partner_planned_meals = {
            body: {
                own: planRow({ id: PLAN_2, user_id: ME, notes: "mine only" }),
                partner: planRow({
                    planned_by: ME,
                    notes: null,
                    saved_meal_id: null,
                }),
            },
        };
        const result = await createPartnerPlannedMeals(ME, THEM, {
            own: draft(),
            partner: draft({ planned_for: "2026-12-20T03:00:00.000Z" }),
        });
        expect(calls).toEqual(["rpc insert_partner_planned_meals"]);
        const args = rpcArgs.insert_partner_planned_meals!;
        expect(args.p_user_id).toBe(ME);
        // Who the meal was prepared for: the rpc refuses a newer partner.
        expect(args.p_partner_id).toBe(THEM);
        expect(args.p_own).toMatchObject({
            notes: "mine only",
            saved_meal_id: SAVED,
            calories: 400,
        });
        expect(args.p_partner).toMatchObject({
            planned_for: "2026-12-20T03:00:00.000Z",
            notes: null,
            saved_meal_id: null,
            calories: 400,
        });
        expect(args.p_own_items).toHaveLength(1);
        expect(args.p_partner_items).toHaveLength(1);
        expect(result.own?.notes).toBe("mine only");
        expect(result.partner).toMatchObject({ id: PLAN, added_by_me: true });
        expect(result.partner.items[0]!.name).toBe("lentils");
        expect(result.partner).not.toHaveProperty("notes");
    });

    test("partner only sends a null own plan", async () => {
        rpcReplies.insert_partner_planned_meals = {
            body: { own: null, partner: planRow({ planned_by: ME }) },
        };
        const result = await createPartnerPlannedMeals(ME, THEM, {
            own: null,
            partner: draft(),
        });
        expect(result.own).toBeNull();
        const args = rpcArgs.insert_partner_planned_meals!;
        expect([args.p_own, args.p_own_items]).toEqual([null, null]);
    });

    test("each refusal is its own error", async () => {
        const refusals = [
            ["no_partner", NoPartnerError],
            ["planned_meal_limit", PlannedMealLimitError],
            ["partner_planned_meal_limit", PartnerPlannedMealLimitError],
        ] as const;
        for (const [message, type] of refusals) {
            rpcReplies.insert_partner_planned_meals = {
                status: 400,
                body: { code: "P0001", message },
            };
            await expect(
                createPartnerPlannedMeals(ME, THEM, {
                    own: draft(),
                    partner: draft(),
                }),
            ).rejects.toBeInstanceOf(type);
        }
    });

    test("delete goes through the rpc, and null means not theirs to delete", async () => {
        expect(await deletePartnerPlannedMeal(ME, "nope")).toBeNull();
        expect(calls).toEqual([]);
        expect(await deletePartnerPlannedMeal(ME, PLAN)).toBeNull();
        expect(rpcArgs.delete_partner_planned_meal).toEqual({
            p_user_id: ME,
            p_planned_id: PLAN,
        });
        rpcReplies.delete_partner_planned_meal = {
            body: planRow({ planned_by: ME }),
        };
        const gone = await deletePartnerPlannedMeal(ME, PLAN);
        expect(gone).toMatchObject({ id: PLAN, description: "Soup" });
        expect(JSON.stringify(gone)).not.toContain("PRIVATE NOTE");
    });

    test("the owner's own read says who planned it", async () => {
        tables.planned_meals = [
            planRow({ user_id: ME, planned_by: THEM }),
            planRow({ id: PLAN_2, user_id: ME }),
        ];
        expect((await getPlannedMeal(ME, PLAN))?.planned_by).toBe(THEM);
        expect((await getPlannedMeal(ME, PLAN_2))?.planned_by).toBeNull();
        // The mark a disconnect leaves, read on its own.
        tables.planned_meals = [
            planRow({ user_id: ME, added_by_partner: true }),
        ];
        expect(await getPlannedMeal(ME, PLAN)).toMatchObject({
            planned_by: null,
            added_by_partner: true,
            partner_text: false,
        });
        // Planned by the owner from a saved meal holding a partner's text.
        tables.planned_meals = [planRow({ user_id: ME, partner_text: true })];
        expect(await getPlannedMeal(ME, PLAN)).toMatchObject({
            planned_by: null,
            added_by_partner: false,
            partner_text: true,
        });
    });
});

// The SQL itself needs a database to run; these pin the clauses that nothing
// above would miss if an edit dropped them.
describe("the migration", () => {
    const sql = readFileSync(
        new URL(
            "../supabase/migrations/20261219120000_meal_partners.sql",
            import.meta.url,
        ),
        "utf8",
    );
    /** One function's body, whitespace collapsed. */
    const body = (name: string) => {
        const start = sql.indexOf(`create or replace function public.${name}(`);
        expect(start, name).toBeGreaterThan(-1);
        return sql
            .slice(start, sql.indexOf("\n$$;", start))
            .replace(/\s+/g, " ");
    };

    test("every function that relies on a pair takes it from the locked rows", () => {
        expect(body("lock_partner_link")).toContain(
            "where user_id = p_user_id or partner_id = p_user_id order by user_id for update",
        );
        for (const name of [
            "disconnect_partner",
            "rename_partner",
            "insert_partner_planned_meals",
            "delete_partner_planned_meal",
        ])
            expect(body(name), name).toContain(
                "begin v_partner := public.lock_partner_link(p_user_id); if v_partner is",
            );
    });

    test("delete takes only the caller's own additions on the current partner's plan", () => {
        expect(body("delete_partner_planned_meal")).toContain(
            "where id = p_planned_id and user_id = v_partner and planned_by = p_user_id returning",
        );
    });

    test("insert refuses another pairing than the one the meal was prepared for", () => {
        const insert = body("insert_partner_planned_meals");
        expect(insert).toContain(
            "if v_partner is distinct from p_partner_id or v_partner is null then raise exception",
        );
        expect(insert).toContain(
            `p_partner || '{"notes": null, "saved_meal_id": null}'::jsonb`,
        );
        expect(insert).toContain("message = 'partner_planned_meal_limit'");
        expect(insert).toContain(
            "set planned_by = p_user_id, added_by_partner = true where id",
        );
    });

    test("disconnect removes both rows, clears planned_by both ways and keeps the mark", () => {
        const disconnect = body("disconnect_partner");
        expect(disconnect).toContain(
            "delete from public.partner_links where user_id in (p_user_id, v_partner);",
        );
        expect(disconnect).toContain(
            "set planned_by = null where (user_id = p_user_id and planned_by = v_partner) or (user_id = v_partner and planned_by = p_user_id);",
        );
        expect(disconnect).toContain(
            "delete from public.partner_invites where inviter_id in (p_user_id, v_partner);",
        );
        expect(disconnect).not.toContain("added_by_partner");
    });

    test("disconnect and rename compare the pairing after locking it", () => {
        for (const [name, check] of [
            [
                "disconnect_partner",
                "user_id = p_user_id and created_at = p_since",
            ],
            ["rename_partner", "user_id = p_user_id and created_at = p_since"],
        ] as const) {
            const sqlBody = body(name);
            expect(sqlBody.indexOf(check), name).toBeGreaterThan(
                sqlBody.indexOf("lock_partner_link(p_user_id)"),
            );
            expect(sqlBody).toContain("'changed'");
        }
    });

    test("an invite is created under accept's lock, and not while paired", () => {
        const create = body("create_partner_invite");
        const order = [
            "pg_advisory_xact_lock( pg_catalog.hashtext('accept_partner_invite'), pg_catalog.hashtext(p_user_id::text) )",
            "where user_id = p_user_id or partner_id = p_user_id",
            "return 'already_paired'",
            "insert into public.partner_invites",
        ].map((part) => create.indexOf(part));
        expect(order).not.toContain(-1);
        expect(order).toEqual([...order].sort((a, b) => a - b));
    });

    test("every copy of a partner's text keeps the mark, and no update touches it", () => {
        const fromSaved =
            "s.id = (p_meal->>'saved_meal_id')::uuid and s.user_id = p_user_id and s.added_by_partner";
        expect(body("insert_meal_with_items")).toContain(fromSaved);
        expect(body("insert_planned_meal")).toContain(fromSaved);
        // Optional keys: the code running before the deploy does not send them.
        expect(body("insert_meal_with_items")).toContain(
            "coalesce((p_meal->>'added_by_partner')::boolean, false)",
        );
        expect(body("insert_saved_meal")).toContain(
            "coalesce((p_saved->>'added_by_partner')::boolean, false)",
        );
        const confirm = body("confirm_planned_meal");
        expect(confirm).toContain(
            "returning added_by_partner or partner_text into v_partner_text",
        );
        expect(confirm).toContain(
            "p_meal || jsonb_build_object('added_by_partner', v_partner_text)",
        );
        expect(sql).not.toContain("function public.update_");
    });

    test("accept locks both members in key order, then checks again", () => {
        const accept = body("accept_partner_invite");
        const order = [
            "least(v_key_a, v_key_b)",
            "greatest(v_key_a, v_key_b)",
            "where user_id = p_user_id or partner_id = p_user_id",
            "for update",
            "where user_id = v_inviter or partner_id = v_inviter",
            "insert into public.partner_links",
            "delete from public.partner_invites where inviter_id in (p_user_id, v_inviter)",
        ].map((part) => accept.indexOf(part));
        expect(order).not.toContain(-1);
        expect(order).toEqual([...order].sort((a, b) => a - b));
    });

    test("no function is callable by anon or authenticated", () => {
        const names = [
            ...sql.matchAll(/create or replace function public\.(\w+)\(/g),
        ].map((m) => m[1]!);
        expect(names).toHaveLength(11);
        for (const name of names) {
            expect(body(name)).toContain(
                "security definer set search_path = ''",
            );
            expect(sql).toMatch(
                new RegExp(
                    `revoke all on function public\\.${name}\\([^)]*\\)\\s+from public, anon, authenticated`,
                ),
            );
        }
    });
});

describe("deleteAllUserData", () => {
    test("revokes sessions and personal keys before clearing the invite and pairing", async () => {
        rpcReplies.disconnect_partner = { body: "none" };
        await deleteAllUserData(ME);
        expect(calls.slice(0, 4)).toEqual([
            "DELETE dashboard_sessions",
            "DELETE personal_api_keys",
            "DELETE partner_invites",
            "rpc disconnect_partner",
        ]);
        // Whichever pairing there is.
        expect(rpcArgs.disconnect_partner).toEqual({
            p_user_id: ME,
            p_since: null,
        });
        expect(calls.at(-1)).toContain("/auth/v1/admin/users/");
    });

    test("cached access tokens stop working with the account", async () => {
        rpcReplies.disconnect_partner = { body: "none" };
        const expiry = Date.now() + 3_600_000;
        tokenCache.remember("mine", ME, expiry, tokenCache.epoch);
        tokenCache.remember("other", "someone-else", expiry, tokenCache.epoch);
        try {
            await deleteAllUserData(ME);
            expect(tokenCache.get("mine")).toBeUndefined();
            expect(tokenCache.get("other")).toBe("someone-else");
        } finally {
            tokenCache.clear();
        }
    });

    test("a failed disconnect stops the deletion", async () => {
        rpcReplies.disconnect_partner = {
            status: 500,
            body: { code: "XX000", message: "boom" },
        };
        await expect(deleteAllUserData(ME)).rejects.toThrow(
            "Failed to disconnect partner: boom",
        );
        expect(calls).not.toContain("DELETE planned_meals");
    });
});
