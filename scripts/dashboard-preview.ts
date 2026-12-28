// Local preview of the web dashboard, with fixture data and no Supabase.
//
//   bun run dashboard:preview        # then open http://localhost:8788/dashboard
//
// Serves the page exactly as scripts/gen-dashboard.ts renders it (rendered
// on every request; the package script runs under `bun --watch`, so editing
// src/copy/dashboard.ts or the generator restarts it — no re-run of the
// generator needed), plus public/dashboard.js, site.js, styles.css and the icons,
// the real assembled widgets at /dashboard/widget/:key (getWidgetHtml, with
// the CSP the production route sends), and fixture JSON for every
// /api/dashboard/* route the page calls. The tool fixtures are the widget
// harness's own (scripts/harness-day-view.ts, goal-progress-fixtures.ts,
// trends-scenarios.ts, digest-fixture.ts) plus a weight history built with
// the real src/weight-trend.ts, so the widgets draw what the server would.
//
// The page's own query string picks a state, read here from each API call's
// Referer (dashboard.js knows nothing about it):
//
//   ?variant=normal     fixtures (default)
//   ?variant=loading    every data call hangs: the skeletons stay up
//   ?variant=error      every data call answers 503: the first-load banner
//   ?variant=stale      the first load works, every later one fails: the
//                       refresh banner over the last good data (click
//                       Try again, or wait for the 60 s refresh)
//   ?variant=empty      an account with nothing logged
//   ?variant=signedout  every call answers 401: dashboard.js goes to sign-in
//
//   ?partner=new        (beside any variant) someone just accepted this
//                       user's invite: the meal partner banner
//
// The API dialog's personal keys are a fake that really changes as you use it
// (one per ?keys=, started over on every load of the page). Beside any variant;
// ?variant=empty has no keys unless ?keys= says otherwise:
//
//   ?keys=default       one in use, one never used, one expired
//   ?keys=none          no keys yet
//   ?keys=limit         five active keys, one with a 60-character name: no
//                       more can be created until one is revoked
//   ?keys=slow          the default keys, every change takes four seconds
//   ?keys=failing       the keys load, every change answers 503
//   ?keys=ratelimited   every call for the keys answers 429
//
// The keys it creates open nothing: /api/v1/days is not served here, only the
// real /api/v1/openapi.json that the dialog links to.
//
// The meal partner page (scripts/gen-partner.ts, public/partner.js) is at
// http://localhost:8788/partner, with a fake pairing that really changes as
// you use it (one per ?state=, started over on every load of the page):
//
//   ?state=none         no partner, no invite (default): create a link
//   ?state=invited      an invite is out, its link no longer shown
//   ?state=paired       a partner
//   ?state=new          the same, accepted since the last visit
//   ?state=longname     a partner with a 40-character name
//   ?state=signedout    every call answers 401
//   ?state=unavailable  every call answers 503
//   ?state=ratelimited  every call answers 429
//   ?state=failing      the page loads, every change answers 503
//   ?state=loading      every call hangs
//
// Add an invite link's fragment to open one: #invite=ok shows the accept
// step, #invite=own your own link, anything else an invite that no longer
// works (/partner?state=paired#invite=ok: one opened while already paired;
// ?state=paired#invite=used: the used link of this pair, opened again).
//
// Locales: /de/dashboard etc. render that locale (English strings until its
// dashboard.<locale>.ts exists). Nothing here is served by the production
// app; scripts/ is dev-only.

import { z } from "zod";
import { renderDashboard } from "./gen-dashboard.js";
import { renderPartner } from "./gen-partner.js";
import { summaryScenario } from "./harness-day-view.js";
import { goalProgressFixture } from "./goal-progress-fixtures.js";
import { trendsScenario } from "./trends-scenarios.js";
import { digestFixture } from "./digest-fixture.js";
import { LOCALES, type SiteLocale } from "../src/routes.js";
import { BODY_MEASUREMENT_KINDS } from "../src/units.js";
import { getWidgetHtml } from "../src/widgets.js";
import {
    WEIGHT_ENTRIES_META_KEY,
    WEIGHT_SERIES_META_KEY,
} from "../src/widgets.js";
import { analyzeWeightHistory, defaultRangeFor } from "../src/weight-trend.js";
import {
    buildWeightEntriesMeta,
    type WeightEntryRow,
} from "../src/weight-widget.js";
import { fromGrams } from "../src/units.js";
import { shiftLocalDate } from "../src/tz.js";
import { createPersonalApi } from "../src/personal-api.js";
import type { KeyMetadata } from "../src/db/personal-keys.js";
import { newOpaqueToken, PERSONAL_KEY_PREFIX } from "../src/token-hash.js";

const PORT = Number(process.env.DASHBOARD_PREVIEW_PORT ?? 8788);
const TZ = "Europe/Kyiv";
const WIDGETS = [
    "nutrition-summary",
    "goal-progress",
    "trends",
    "weight-trends",
    "digest",
];
const CSRF = "preview-csrf-token";
const WIDGET_CSP =
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'";

type Variant = "normal" | "loading" | "error" | "stale" | "empty" | "signedout";
const VARIANTS: Variant[] = [
    "normal",
    "loading",
    "error",
    "stale",
    "empty",
    "signedout",
];

function today(): string {
    return new Intl.DateTimeFormat("en-CA", {
        timeZone: TZ,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
    }).format(new Date());
}

// ---------- fixtures ----------

/** Deterministic noise in [0, 1). */
function rnd(i: number, seed = 1): number {
    const x = Math.sin(i * 12.9898 + seed * 78.233) * 43758.5453;
    return x - Math.floor(x);
}

const GOAL = 2200;
function dayCalories(date: string, i: number, t: string, empty: boolean) {
    if (empty || date > t || rnd(i, 3) < 0.08) return null;
    return date === t ? 1462 : Math.round(1880 + rnd(i, 5) * 700);
}

function dayStatus(calories: number | null) {
    const band = GOAL * 0.05;
    if (calories == null) return "none";
    if (calories - GOAL > band) return "over";
    return GOAL - calories > band ? "under" : "on";
}

function calendarDays(from: string, to: string, empty: boolean) {
    const t = today();
    const out = [];
    for (let d = from; d <= to; d = shiftLocalDate(d, 1)) {
        const i = Math.round(
            (Date.parse(d + "T00:00:00Z") -
                Date.parse("2026-01-01T00:00:00Z")) /
                864e5,
        );
        const calories = dayCalories(d, i, t, empty);
        const mealCount = calories == null ? 0 : 3 + Math.floor(rnd(i, 7) * 3);
        out.push({
            date: d,
            calories,
            goal: GOAL,
            mealCount,
            water_ml:
                calories == null ? 0 : 1500 + Math.round(rnd(i, 9) * 1200),
            status: dayStatus(calories),
        });
    }
    return out;
}

const SAVED = [
    {
        id: "s1",
        name: "Chicken & rice bowl",
        meal_type: "lunch",
        calories: 642,
        protein_g: 48,
        carbs_g: 72,
        fat_g: 16,
        itemCount: 4,
    },
    {
        id: "s2",
        name: "Overnight oats with berries",
        meal_type: "breakfast",
        calories: 410,
        protein_g: 18,
        carbs_g: 62,
        fat_g: 10,
        itemCount: 5,
    },
    {
        id: "s3",
        name: "Protein shake",
        meal_type: "post_workout",
        calories: 230,
        protein_g: 32,
        carbs_g: 14,
        fat_g: 5,
        itemCount: 3,
    },
    {
        id: "s4",
        name: "Salmon, potatoes & salad",
        meal_type: "dinner",
        calories: 690,
        protein_g: 42,
        carbs_g: 55,
        fat_g: 32,
        itemCount: 4,
    },
];

const MEALS: [number, string, string, number, string[]][] = [
    [
        0,
        "12:40",
        "Chicken & rice bowl",
        642,
        ["Basmati rice", "Chicken breast", "Broccoli", "Soy glaze"],
    ],
    [
        0,
        "08:05",
        "Greek yogurt, oats & blueberries",
        452,
        ["Greek yogurt", "Rolled oats", "Blueberries"],
    ],
    [
        2,
        "19:30",
        "Salmon, potatoes & salad",
        690,
        ["Salmon fillet", "New potatoes", "Mixed salad"],
    ],
    [
        3,
        "13:10",
        "Fried rice with egg",
        580,
        ["Jasmine rice", "Egg", "Spring onion", "Peas"],
    ],
    [
        6,
        "12:55",
        "Chicken & rice bowl",
        605,
        ["Basmati rice", "Chicken breast", "Broccoli", "Soy glaze"],
    ],
    [
        9,
        "20:15",
        "Burrito bowl",
        720,
        ["Brown rice", "Black beans", "Beef mince", "Salsa"],
    ],
    [
        12,
        "08:20",
        "Overnight oats with berries",
        395,
        ["Rolled oats", "Milk", "Raspberries"],
    ],
    [
        15,
        "13:00",
        "Rice cakes & peanut butter",
        310,
        ["Rice cakes", "Peanut butter"],
    ],
];

function search(q: string) {
    const ql = q.toLowerCase();
    const t = today();
    const meals = MEALS.map(([ago, time, description, calories, items], i) => ({
        id: "m" + i,
        date: shiftLocalDate(t, -ago),
        time,
        description,
        meal_type: null,
        calories,
        items: description.toLowerCase().includes(ql)
            ? []
            : items.filter((n) => n.toLowerCase().includes(ql)),
    })).filter(
        (m) => m.description.toLowerCase().includes(ql) || m.items.length,
    );
    const savedMeals = SAVED.filter((s) =>
        s.name.toLowerCase().includes(ql),
    ).map((s) => ({ id: s.id, name: s.name, calories: s.calories }));
    return { meals, savedMeals };
}

function measurements(empty: boolean) {
    if (empty)
        return {
            unit: "cm",
            sites: [],
            unmeasured: [...BODY_MEASUREMENT_KINDS],
        };
    const latest = "2026-11-03";
    const first = "2026-08-04";
    const rows: [string, number, number | null, number][] = [
        ["waist", 84.0, 86.5, 9],
        ["hips", 98.0, 99.0, 9],
        ["neck", 38.0, null, 1],
        ["chest", 101.5, 101.0, 7],
        ["upper_arm", 34.5, 33.5, 6],
        ["thigh", 57.0, 58.0, 6],
    ];
    const sites = rows.map(([kind, v, f, n]) => ({
        kind,
        latest: { value: v, unit: "cm", date: latest },
        first: f == null ? null : { value: f, unit: "cm", date: first },
        entries: n,
    }));
    const seen = new Set(rows.map((r) => r[0]));
    return {
        unit: "cm",
        sites,
        unmeasured: BODY_MEASUREMENT_KINDS.filter((k) => !seen.has(k)),
    };
}

/** A year of weigh-ins, 81.6 → 78.3 kg with noise and a few skipped days. */
function weightResult(days: number, empty: boolean) {
    const end = today();
    const rows: WeightEntryRow[] = [];
    if (!empty) {
        for (let i = 364; i >= 0; i--) {
            if (i > 0 && rnd(i, 11) < 0.22) continue;
            const kg = 78.3 + (i / 364) * 3.3 + (rnd(i, 13) - 0.5) * 0.9;
            rows.push({
                logged_at: `${shiftLocalDate(end, -i)}T07:${String(10 + Math.floor(rnd(i, 2) * 40)).padStart(2, "0")}:00+02:00`,
                weight_g: Math.round((i === 0 ? 78.3 : kg) * 1000),
                notes: i === 3 ? "After a long run" : null,
            });
        }
    }
    const a = analyzeWeightHistory(rows, TZ, "kg", end);
    const cutoff = shiftLocalDate(end, -29);
    return {
        structuredContent: {
            end_date: end,
            unit: "kg",
            target: 76,
            default_range: defaultRangeFor(days),
            locale: "en",
            days: a.days
                .filter((d) => d.date >= cutoff)
                .map((d) => ({
                    date: d.date,
                    weight: fromGrams(d.weight_g, "kg"),
                })),
        },
        _meta: {
            [WEIGHT_SERIES_META_KEY]: a.meta,
            [WEIGHT_ENTRIES_META_KEY]: buildWeightEntriesMeta(
                rows,
                TZ,
                "kg",
                end,
                end,
            ),
        },
    };
}

function toolResult(
    name: string,
    args: Record<string, unknown>,
    empty: boolean,
): { structuredContent: unknown; _meta: unknown } | null {
    switch (name) {
        case "get_nutrition_summary": {
            const s = summaryScenario(empty ? "nothing" : "today");
            return s && { structuredContent: s.result, _meta: s.meta };
        }
        case "get_goal_progress": {
            const g = goalProgressFixture(empty ? "empty" : "typical", "us");
            return { structuredContent: g.result, _meta: g.meta };
        }
        case "get_trends": {
            const t = trendsScenario(empty ? "empty" : "typical", null);
            const days = Number(args.days) || 30;
            return {
                structuredContent: {
                    ...t.result,
                    default_range: days <= 7 ? 7 : days <= 14 ? 14 : 30,
                },
                _meta: t.meta,
            };
        }
        case "get_weight_trends":
            return weightResult(Number(args.days) || 30, empty);
        case "get_digest": {
            const f = digestFixture(
                new URLSearchParams({
                    period: String(args.period ?? "yesterday"),
                    scenario: empty ? "empty" : "typical",
                }),
            );
            return { structuredContent: f.result, _meta: f.meta };
        }
    }
    return null;
}

// ---------- the meal partner page ----------

const PARTNER_STATES = [
    "none",
    "invited",
    "paired",
    "new",
    "longname",
    "signedout",
    "unavailable",
    "ratelimited",
    "failing",
    "loading",
] as const;
type PartnerState = (typeof PARTNER_STATES)[number];

interface FakePairing {
    partner: { name: string; since: string; isNew: boolean } | null;
    invite: { expiresAt: string } | null;
}
const pairings = new Map<PartnerState, FakePairing>();
const inADay = () => new Date(Date.now() + 864e5).toISOString();

function freshPairing(state: PartnerState): FakePairing {
    const since = "2026-12-19T09:30:00.000Z";
    const partner =
        state === "paired" || state === "new" || state === "failing"
            ? { name: "Maria", since, isNew: state === "new" }
            : state === "longname"
              ? {
                    name: "Maximiliane-Alexandra von Hohenstaufenxx",
                    since,
                    isNew: false,
                }
              : null;
    return {
        partner,
        invite: state === "invited" ? { expiresAt: inADay() } : null,
    };
}

function partnerState(search: URLSearchParams | undefined): PartnerState {
    const v = search?.get("state") ?? "";
    return (PARTNER_STATES as readonly string[]).includes(v)
        ? (v as PartnerState)
        : "none";
}

const refuse = (status: number, error: string) =>
    json({ ok: false, error, message: "Preview." }, status);

/** States in which every call, reads included, is refused. */
const REFUSING_STATES: Partial<Record<PartnerState, [number, string]>> = {
    signedout: [401, "unauthenticated"],
    unavailable: [503, "unavailable"],
    ratelimited: [429, "rate_limited"],
};

/** Preview or accept the invite behind a link's token. */
function openInvite(
    p: FakePairing,
    action: "preview" | "accept",
    token: unknown,
): Response {
    if (token === "own") return refuse(409, "own_invite");
    if (token !== "ok") return refuse(404, "invalid_invite");
    if (p.partner) return refuse(409, "already_paired");
    if (action === "preview")
        return json({
            ok: true,
            inviterName: "Maria",
            expiresAt: inADay(),
        });
    p.partner = {
        name: "Maria",
        since: new Date().toISOString(),
        isNew: false,
    };
    p.invite = null;
    return json({ ok: true });
}

/** Apply one POST (the path after /api/dashboard/partner/) to the pairing. */
function changePairing(
    p: FakePairing,
    action: string,
    body: Record<string, unknown>,
): Response {
    const name = String(body.name ?? "").trim();
    switch (action) {
        case "invite":
            if (p.partner) return refuse(409, "already_paired");
            p.invite = { expiresAt: inADay() };
            return json({
                ok: true,
                token: "Pv3wT0kenPv3wT0kenPv3wT0kenPv3wT0kenPv3wT0k",
                ...p.invite,
            });
        case "invite/cancel":
            p.invite = null;
            return json({ ok: true });
        case "preview":
        case "accept":
            return openInvite(p, action, body.token);
        case "rename":
            if (!p.partner) return refuse(400, "bad_request");
            if (body.since !== p.partner.since)
                return refuse(409, "partner_changed");
            p.partner.name = name;
            return json({ ok: true });
        case "seen":
            if (p.partner) p.partner.isNew = false;
            return json({ ok: true });
        case "disconnect":
            if (p.partner && body.since !== p.partner.since)
                return refuse(409, "partner_changed");
            p.partner = null;
            return json({ ok: true });
    }
    return refuse(404, "bad_request");
}

/** The fake /api/dashboard/partner*, answering like src/partner-api.ts. */
async function partnerResponse(req: Request, url: URL): Promise<Response> {
    const ref = req.headers.get("referer");
    const search = ref ? new URL(ref).searchParams : undefined;
    if (url.pathname === "/api/dashboard/partner" && !search?.has("state")) {
        // Asked by the dashboard, or by /partner without a state.
        if (search?.get("partner") === "new")
            return json({ ok: true, ...freshPairing("new") });
    }
    const state = partnerState(search);
    await Bun.sleep(150);
    if (state === "loading") await new Promise(() => {});
    const refusal = REFUSING_STATES[state];
    if (refusal) return refuse(...refusal);
    const p = pairings.get(state) ?? freshPairing(state);
    pairings.set(state, p);
    if (req.method === "GET") return json({ ok: true, ...p });
    if (state === "failing") return refuse(503, "unavailable");
    const body = (await req.json()) as Record<string, unknown>;
    const action = url.pathname.slice("/api/dashboard/partner/".length);
    return changePairing(p, action, body);
}

// ---------- the API dialog's personal keys ----------

const KEYS_PATH = "/api/dashboard/api-keys";
const KEYS_STATES = [
    "default",
    "none",
    "limit",
    "slow",
    "failing",
    "ratelimited",
] as const;
type KeysState = (typeof KEYS_STATES)[number];

const MAX_ACTIVE_KEYS = 5;
const HOUR = 36e5;
const DAY = 24 * HOUR;
const keyrings = new Map<KeysState, KeyMetadata[]>();

/** A key made and last used that long ago: it expires a week after its last
 *  use, or after its creation when it never had one. */
function fakeKey(
    name: string,
    last_four: string,
    createdAgo: number,
    usedAgo: number | null,
): KeyMetadata {
    const at = (ago: number) => new Date(Date.now() - ago).toISOString();
    return {
        id: crypto.randomUUID(),
        name,
        last_four,
        scope: "days:read",
        created_at: at(createdAgo),
        last_used_at: usedAgo == null ? null : at(usedAgo),
        expires_at: at((usedAgo ?? createdAgo) - 7 * DAY),
    };
}

/** Oldest first, as the server lists them. */
function freshKeys(state: KeysState): KeyMetadata[] {
    if (state === "none") return [];
    if (state === "limit")
        return [
            fakeKey("Home dashboard", "x7Qa", 40 * DAY, 2 * HOUR),
            fakeKey("Weekly spreadsheet", "9_Lm", 33 * DAY, 3 * DAY),
            fakeKey(
                "Kitchen tablet, the one on the fridge with the cracked glass",
                "T-2v",
                21 * DAY,
                DAY,
            ),
            fakeKey("Phone shortcut", "kR04", 6 * DAY, null),
            fakeKey("Backup script", "Wb8e", DAY, 5 * HOUR),
        ];
    return [
        fakeKey("Old laptop", "p3Zd", 40 * DAY, 12 * DAY),
        fakeKey("Home dashboard", "x7Qa", 19 * DAY, 3 * HOUR),
        fakeKey("Phone shortcut", "kR04", 2 * DAY, null),
    ];
}

function keysState(search: URLSearchParams | undefined): KeysState {
    const v = search?.get("keys") ?? "";
    if ((KEYS_STATES as readonly string[]).includes(v)) return v as KeysState;
    return search?.get("variant") === "empty" ? "none" : "default";
}

const keyExpired = (key: KeyMetadata) =>
    Date.parse(key.expires_at) <= Date.now();

/** This API's failures carry a code and no message. */
const refuseKeys = (status: number, error: string) =>
    json({ ok: false, error }, status);

// The bodies src/personal-key-api.ts takes.
const REVOKE_BODY = z.strictObject({ csrf: z.string() });
const CREATE_BODY = REVOKE_BODY.extend({
    name: z
        .string()
        .trim()
        .min(1)
        .max(60)
        .regex(/^[^\p{Cc}]+$/u),
});

function createKey(keys: KeyMetadata[], body: unknown): Response {
    const parsed = CREATE_BODY.safeParse(body);
    if (!parsed.success) return refuseKeys(400, "bad_request");
    if (keys.filter((k) => !keyExpired(k)).length >= MAX_ACTIVE_KEYS)
        return refuseKeys(409, "key_limit_reached");
    const key = PERSONAL_KEY_PREFIX + newOpaqueToken();
    const metadata = fakeKey(parsed.data.name, key.slice(-4), 0, null);
    keys.push(metadata);
    return json({ ok: true, key, metadata }, 201);
}

function revokeKey(keys: KeyMetadata[], id: string, body: unknown): Response {
    if (!REVOKE_BODY.safeParse(body).success)
        return refuseKeys(400, "bad_request");
    const i = keys.findIndex((k) => k.id === id);
    if (i < 0) return refuseKeys(404, "not_found");
    keys.splice(i, 1);
    return json({ ok: true });
}

/** Apply one POST to the keys: a create, or a revoke by the id in the path. */
async function changeKeys(
    req: Request,
    path: string,
    keys: KeyMetadata[],
): Promise<Response> {
    const type = req.headers.get("content-type")?.split(";")[0]?.trim();
    if (type?.toLowerCase() !== "application/json")
        return refuseKeys(400, "bad_request");
    const body = (await req.json().catch(() => null)) as {
        csrf?: unknown;
    } | null;
    if (body?.csrf !== CSRF) return refuseKeys(403, "forbidden");
    if (path === KEYS_PATH) return createKey(keys, body);
    const id = path.slice(KEYS_PATH.length).match(/^\/([^/]+)\/revoke$/)?.[1];
    return id ? revokeKey(keys, id, body) : refuseKeys(404, "not_found");
}

/** The fake /api/dashboard/api-keys*, answering like src/personal-key-api.ts. */
async function keysResponse(req: Request, path: string): Promise<Response> {
    const ref = req.headers.get("referer");
    const state = keysState(ref ? new URL(ref).searchParams : undefined);
    if (state === "ratelimited") {
        const limited = refuseKeys(429, "rate_limited");
        limited.headers.set("retry-after", "60");
        return limited;
    }
    const keys = keyrings.get(state) ?? freshKeys(state);
    keyrings.set(state, keys);
    if (req.method === "GET")
        return json({
            ok: true,
            keys: keys.map((k) => ({ ...k, expired: keyExpired(k) })),
        });
    if (state === "failing") return refuseKeys(503, "unavailable");
    if (state === "slow") await Bun.sleep(4000);
    return changeKeys(req, path, keys);
}

/** Only its OpenAPI document is served, which reads no database. */
const personalApi = createPersonalApi();

// ---------- server ----------

const JSON_HEADERS = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "private, no-store",
};
const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });

/** The page's ?variant=, read off the API call's Referer. */
function variantOf(req: Request): Variant {
    const ref = req.headers.get("referer");
    let v: string | null = null;
    try {
        if (ref) v = new URL(ref).searchParams.get("variant");
    } catch {}
    return (VARIANTS as string[]).includes(v ?? "") ? (v as Variant) : "normal";
}

/** ?variant=stale: per page load, the first round of calls succeeds. */
const staleSeen = new Map<string, number>();

/** Count this page load's status calls; from the second on, they fail. */
function staleCallFails(req: Request, path: string): boolean {
    if (path !== "/api/dashboard/status") return false;
    const key = req.headers.get("referer") ?? "";
    const n = (staleSeen.get(key) ?? 0) + 1;
    staleSeen.set(key, n);
    return n > 1;
}

function searchResponse(params: URLSearchParams, empty: boolean): Response {
    const q = (params.get("q") ?? "").trim();
    if (q.length < 2 || q.length > 100)
        return json(
            { ok: false, error: "bad_request", message: "Bad query." },
            400,
        );
    return json({
        ok: true,
        ...(empty ? { meals: [], savedMeals: [] } : search(q)),
    });
}

function toolResponse(
    path: string,
    params: URLSearchParams,
    empty: boolean,
): Response {
    const name = decodeURIComponent(path.slice("/api/dashboard/tool/".length));
    let args: Record<string, unknown> = {};
    try {
        args = JSON.parse(params.get("args") ?? "{}");
    } catch {}
    const r = toolResult(name, args, empty);
    if (!r)
        return json(
            { ok: false, error: "bad_request", message: "Unknown tool." },
            400,
        );
    return json({ ok: true, ...r });
}

/** The fixture behind each data route. */
function dataResponse(
    path: string,
    params: URLSearchParams,
    empty: boolean,
): Response {
    if (path === "/api/dashboard/status")
        return json({
            ok: true,
            timezone: TZ,
            locale: "en",
            today: today(),
            weightUnit: "kg",
            lengthUnit: "cm",
            lastLoggedAt: empty ? null : new Date().toISOString(),
            hasData: !empty,
        });
    if (path === "/api/dashboard/calendar") {
        const from = params.get("from") ?? today();
        const to = params.get("to") ?? today();
        return json({ ok: true, days: calendarDays(from, to, empty) });
    }
    if (path === "/api/dashboard/search") return searchResponse(params, empty);
    if (path === "/api/dashboard/saved-meals")
        return json({ ok: true, savedMeals: empty ? [] : SAVED });
    if (path === "/api/dashboard/measurements")
        return json({ ok: true, ...measurements(empty) });
    if (path.startsWith("/api/dashboard/tool/"))
        return toolResponse(path, params, empty);
    return json(
        { ok: false, error: "bad_request", message: "Not found." },
        404,
    );
}

async function apiResponse(req: Request, url: URL): Promise<Response> {
    const variant = variantOf(req);
    const path = url.pathname;
    const ref = req.headers.get("referer");
    const signedOut =
        ref !== null && new URL(ref).searchParams.get("state") === "signedout";
    if (variant === "signedout" || signedOut)
        return json(
            { ok: false, error: "unauthenticated", message: "Sign in again." },
            401,
        );
    if (
        path === "/api/dashboard/partner" ||
        path.startsWith("/api/dashboard/partner/")
    )
        return partnerResponse(req, url);
    if (path === "/api/dashboard/session")
        return json({
            ok: true,
            csrf: CSRF,
            locale: "en",
            timezone: TZ,
        });
    if (variant === "loading") await new Promise(() => {});
    if (variant === "error")
        return json(
            {
                ok: false,
                error: "unavailable",
                message: "Try again in a moment.",
                ref: "0badc0de",
            },
            503,
        );
    if (variant === "stale" && staleCallFails(req, path))
        return json(
            {
                ok: false,
                error: "unavailable",
                message: "Try again in a moment.",
            },
            503,
        );
    const empty = variant === "empty";
    // A little latency, so the "Updating…" state is visible.
    await Bun.sleep(150);
    if (path === KEYS_PATH || path.startsWith(KEYS_PATH + "/"))
        return keysResponse(req, path);
    return dataResponse(path, url.searchParams, empty);
}

const STATIC: Record<string, string> = {
    "/dashboard.js": "application/javascript; charset=utf-8",
    "/partner.js": "application/javascript; charset=utf-8",
    "/site.js": "application/javascript; charset=utf-8",
    "/icons.svg": "image/svg+xml",
    "/styles.css": "text/css; charset=utf-8",
    "/favicon.ico": "image/x-icon",
    "/favicon.svg": "image/svg+xml",
    "/apple-touch-icon.png": "image/png",
};

const html = (body: string) =>
    new Response(body, {
        headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
        },
    });

/** The dashboard, with what a load of the page starts over: the first round
 *  that succeeds in ?variant=stale, and the personal keys. */
function dashboardPage(locale: SiteLocale, params: URLSearchParams): Response {
    staleSeen.clear();
    keyrings.delete(keysState(params));
    return html(renderDashboard(locale));
}

/** The dashboard or partner page in any locale, or null for another path. */
function pageResponse(path: string, params: URLSearchParams): Response | null {
    if (path === "/dashboard") return dashboardPage("en", params);
    const m = path.match(/^\/([a-z]{2})\/dashboard$/);
    if (m && (LOCALES as readonly string[]).includes(m[1]!))
        return dashboardPage(m[1] as SiteLocale, params);
    const pm = path.match(/^(?:\/([a-z]{2}))?\/partner$/);
    if (pm && (!pm[1] || (LOCALES as readonly string[]).includes(pm[1]))) {
        pairings.delete(partnerState(params));
        return html(renderPartner((pm[1] ?? "en") as SiteLocale));
    }
    return null;
}

async function widgetResponse(path: string): Promise<Response> {
    const key = decodeURIComponent(path.slice("/dashboard/widget/".length));
    if (!WIDGETS.includes(key))
        return new Response("unknown widget", { status: 404 });
    return new Response(await getWidgetHtml(key), {
        headers: {
            "content-type": "text/html; charset=utf-8",
            "content-security-policy": WIDGET_CSP,
            "cache-control": "no-store",
        },
    });
}

function signInPage(toPartner: boolean): Response {
    return html(
        `<!doctype html><meta charset="utf-8"><title>Sign in (preview)</title><p style="font:16px system-ui;padding:40px">Preview: the page sent you to sign-in (${toPartner ? "return=partner" : "dashboard"}). <a href="${toPartner ? "/partner" : "/dashboard"}">Back, signed in</a></p>`,
    );
}

Bun.serve({
    port: PORT,
    idleTimeout: 0,
    async fetch(req) {
        const url = new URL(req.url);
        const path = url.pathname;
        if (path === "/") return Response.redirect("/dashboard", 302);
        const page = pageResponse(path, url.searchParams);
        if (page) return page;
        if (/^\/fonts\/[\w.-]+\.woff2$/.test(path))
            return new Response(Bun.file(`./public${path}`));
        if (path.startsWith("/api/dashboard/")) return apiResponse(req, url);
        if (path === "/api/v1/openapi.json") return personalApi.fetch(req);
        // The footer's GitHub link asks site.js for a star count.
        if (path === "/api/github-stars") return json({ stars: 128 });
        if (path.startsWith("/dashboard/widget/")) return widgetResponse(path);
        if (path === "/dashboard/login")
            return signInPage(url.searchParams.get("return") === "partner");
        if (path === "/dashboard/logout" && req.method === "POST") {
            const form = await req.formData();
            console.log(`[preview] sign out, csrf=${String(form.get("csrf"))}`);
            return new Response(null, {
                status: 303,
                headers: { location: "/dashboard" },
            });
        }
        if (STATIC[path])
            return new Response(Bun.file(`./public${path}`), {
                headers: {
                    "content-type": STATIC[path]!,
                    "cache-control": "no-store",
                },
            });
        return new Response("not found", { status: 404 });
    },
});

console.log(`dashboard preview on http://localhost:${PORT}/dashboard`);
console.log(`variants: ${VARIANTS.map((v) => `?variant=${v}`).join(" ")}`);
console.log(`API dialog: ${KEYS_STATES.map((v) => `?keys=${v}`).join(" ")}`);
console.log(`meal partner page on http://localhost:${PORT}/partner`);
console.log(`states: ${PARTNER_STATES.map((v) => `?state=${v}`).join(" ")}`);
