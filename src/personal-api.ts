import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { personalKeys } from "./db/personal-keys.js";
import { readDays } from "./personal-days.js";
import { getClientIp } from "./middleware.js";
import {
    checkKnownPersonalLookup,
    checkPersonalRateLimit,
    refundPersonalLookup,
    reservePersonalLookup,
} from "./rate-limit.js";
import { hashSecret, PERSONAL_KEY_PREFIX } from "./token-hash.js";
import { knownPersonalKeys } from "./known-personal-keys.js";
import { dateDiffDays } from "./insights.js";
import { isCalendarDate } from "./health-sync.js";

// Cookie-only management endpoints live in personal-key-api.ts.
const DAYS = "/api/v1/days";
const SPEC = "/api/v1/openapi.json";
export function isPersonalApiPath(path: string) {
    return path === DAYS || path === SPEC;
}
const date = z.iso.date().refine(isCalendarDate);
const query = z.strictObject({ start: date, end: date });
const amount = z.number().nonnegative().nullable();
const nutrients = {
    calories_kcal: amount,
    protein_g: amount,
    carbs_g: amount,
    fat_g: amount,
    water_ml: amount,
};
const dayFields = {
    date,
    ...nutrients,
    weight_kg: amount.describe(
        "Last weigh-in by logged_at, then id, in kilograms.",
    ),
    active_calories_kcal: amount.describe(
        "Activity burned, before credit. Apple Health day totals take precedence over workouts.",
    ),
};
const goals = z.strictObject(nutrients).openapi("DailyGoals");
const day = z
    .union([
        z.strictObject({ ...dayFields, goals }),
        z.strictObject({
            ...dayFields,
            alcohol_g: amount,
            goals: z
                .strictObject({ ...nutrients, alcohol_g: amount })
                .openapi("DailyGoalsWithAlcohol"),
        }),
    ])
    .openapi("Day");
const response = z
    .strictObject({ timezone: z.string(), days: z.array(day).min(1).max(31) })
    .openapi("DaysResponse");
const errors = {
    invalid_key: [401, "Missing or invalid personal API key."],
    key_expired: [
        401,
        "This key has expired. Create a new key in the dashboard.",
    ],
    insufficient_scope: [403, "This key requires days:read."],
    invalid_request: [400, "Provide start and end once each as YYYY-MM-DD."],
    invalid_range: [400, "Choose 1 to 31 days in chronological order."],
    rate_limited: [429, "Please retry later."],
    unavailable: [503, "Service temporarily unavailable."],
} as const;
type Failure = keyof typeof errors;
function fail(c: Context, error: Failure, retry?: number) {
    const [status, message] = errors[error];
    if (status === 401) c.header("WWW-Authenticate", "Bearer");
    if (retry) c.header("Retry-After", String(retry));
    return c.json({ ok: false as const, error, message }, status);
}
function problem(...codes: [Failure, ...Failure[]]) {
    return {
        description: codes.map((code) => errors[code][1]).join(" "),
        content: {
            "application/json": {
                schema: z.strictObject({
                    ok: z.literal(false),
                    error: z.enum(codes),
                    message: z.string(),
                }),
            },
        },
    };
}
const route = createRoute({
    method: "get",
    path: DAYS,
    operationId: "listDays",
    summary: "Read your daily nutrition totals",
    description:
        "Requires days:read. Inclusive, up to 31 local days in ascending order. No record means null, zero is preserved. Only known amounts are summed. Alcohol is omitted unless tracking is enabled. Goals exclude activity credit.",
    security: [{ PersonalKey: [] }],
    request: { query },
    responses: {
        200: {
            description:
                "Daily totals in the account timezone (UTC by default).",
            content: { "application/json": { schema: response } },
        },
        400: problem("invalid_request", "invalid_range"),
        401: problem("invalid_key", "key_expired"),
        403: problem("insufficient_scope"),
        429: {
            ...problem("rate_limited"),
            headers: {
                "Retry-After": {
                    description: "Seconds to wait",
                    schema: { type: "integer" },
                },
            },
        },
        503: problem("unavailable"),
    },
});

// Only the public query is registered with OpenAPI. Never register the parent app.
export function createPersonalApi(
    deps: {
        keys?: Pick<typeof personalKeys, "lookup" | "touch">;
        read?: typeof readDays;
        known?: typeof knownPersonalKeys;
    } = {},
) {
    const app = new OpenAPIHono();
    const keys = deps.keys ?? personalKeys;
    const known = deps.known ?? knownPersonalKeys;
    app.openAPIRegistry.registerComponent("securitySchemes", "PersonalKey", {
        type: "http",
        scheme: "bearer",
        description:
            "Personal key with days:read. Expires after seven days of inactivity.",
    });
    app.openAPIRegistry.registerPath({
        ...route,
        "x-required-scope": "days:read",
    });
    app.get(SPEC, (c) =>
        c.json(
            app.getOpenAPI31Document({
                openapi: "3.1.0",
                info: {
                    title: "Nutrition MCP Personal Read API",
                    version: "1.0.0",
                },
            }),
        ),
    );
    app.get(route.path, async (c) => {
        c.header("Cache-Control", "private, no-store");
        // A missing or malformed key costs no database read, so it spends no
        // budget either.
        const raw = c.req
            .header("Authorization")
            ?.match(/^Bearer (\S+)$/i)?.[1];
        if (
            !raw?.startsWith(PERSONAL_KEY_PREFIX) ||
            !/^[\w-]{43}$/.test(raw.slice(PERSONAL_KEY_PREFIX.length))
        )
            return fail(c, "invalid_key");
        const hash = hashSecret(raw);
        // The lookup is reserved before the read and handed back unless it
        // fails. While a budget is spent, only a key this process has seen
        // valid is still looked up, within a limit of its own.
        const ip = getClientIp(c);
        const slot = reservePersonalLookup(ip);
        if (!slot.allowed) {
            const own = known.has(hash) ? checkKnownPersonalLookup(hash) : slot;
            if (!own.allowed)
                return fail(c, "rate_limited", own.retryAfterSeconds);
        }
        let reserved = slot.allowed;
        const refund = () => {
            if (reserved) refundPersonalLookup(ip, slot.at!);
            reserved = false;
        };
        try {
            const owner = await keys.lookup(hash);
            if (!owner || Date.parse(owner.expires_at) <= Date.now()) {
                known.forget(hash);
                reserved = false;
                return fail(c, owner ? "key_expired" : "invalid_key");
            }
            known.remember(hash);
            refund();
            if (owner.scope !== "days:read")
                return fail(c, "insufficient_scope");
            const limit = checkPersonalRateLimit(owner.user_id);
            if (!limit.allowed)
                return fail(c, "rate_limited", limit.retryAfterSeconds);
            const params = new URL(c.req.url).searchParams;
            const parsed = query.safeParse(Object.fromEntries(params));
            if (!parsed.success || params.size !== 2)
                return fail(c, "invalid_request");
            const { start, end } = parsed.data;
            if (end < start || dateDiffDays(start, end) >= 31)
                return fail(c, "invalid_range");
            const result = response.parse(
                await (deps.read ?? readDays)(owner.user_id, start, end),
            );
            const status = await keys.touch(owner);
            if (status !== "ok") return fail(c, status);
            return c.json(result);
        } catch {
            return fail(c, "unavailable", 1);
        } finally {
            refund();
        }
    });
    return app;
}
