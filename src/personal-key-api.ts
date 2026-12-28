import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
    dashboardSession,
    isSameOriginRequest,
    dashboardCsrfMatches,
} from "./dashboard-auth.js";
import { personalKeys } from "./db/personal-keys.js";
import {
    hashSecret,
    newOpaqueToken,
    PERSONAL_KEY_PREFIX,
} from "./token-hash.js";
import { checkDashboardRateLimit } from "./rate-limit.js";
import { knownPersonalKeys } from "./known-personal-keys.js";
import { isUuid } from "./db/client.js";

const BASE = "/api/dashboard/api-keys";
const create = z.strictObject({
    csrf: z.string(),
    name: z
        .string()
        .trim()
        .min(1)
        .max(60)
        .regex(/^[^\p{Cc}]+$/u),
});
const revoke = create.omit({ name: true });

export function createPersonalKeyRouter(
    deps: {
        session?: MiddlewareHandler;
        keys?: Pick<typeof personalKeys, "list" | "create" | "revoke">;
        known?: typeof knownPersonalKeys;
    } = {},
) {
    const app = new Hono();
    const keys = deps.keys ?? personalKeys;
    const known = deps.known ?? knownPersonalKeys;
    const session = deps.session ?? dashboardSession();
    const guard: MiddlewareHandler = async (c, next) => {
        c.header("Cache-Control", "private, no-store");
        if (c.req.method === "POST" && !isSameOriginRequest(c))
            return c.json({ ok: false, error: "forbidden" }, 403);
        await next();
    };
    const throttle: MiddlewareHandler = async (c, next) => {
        const result = checkDashboardRateLimit(c.get("dashboardUserId"));
        if (!result.allowed) {
            c.header("Retry-After", String(result.retryAfterSeconds ?? 60));
            return c.json({ ok: false, error: "rate_limited" }, 429);
        }
        await next();
    };
    const limit = bodyLimit({
        maxSize: 4096,
        onError: (c) => c.json({ ok: false, error: "bad_request" }, 413),
    });
    app.onError((_err, c) => c.json({ ok: false, error: "unavailable" }, 503));
    app.get(BASE, guard, session, throttle, async (c) => {
        const rows = await keys.list(c.get("dashboardUserId"));
        return c.json({
            ok: true,
            keys: rows.map((row) => ({
                ...row,
                expired: Date.parse(row.expires_at) <= Date.now(),
            })),
        });
    });
    const csrf: MiddlewareHandler = async (c, next) => {
        if (
            c.req
                .header("content-type")
                ?.split(";")[0]
                ?.trim()
                .toLowerCase() !== "application/json"
        )
            return c.json({ ok: false, error: "bad_request" }, 400);
        const body = await c.req.json().catch(() => null);
        if (!dashboardCsrfMatches(c, body?.csrf))
            return c.json({ ok: false, error: "forbidden" }, 403);
        await next();
    };
    app.post(BASE, guard, session, throttle, limit, csrf, async (c) => {
        const body = create.safeParse(await c.req.json());
        if (!body.success)
            return c.json({ ok: false, error: "bad_request" }, 400);
        const key = PERSONAL_KEY_PREFIX + newOpaqueToken();
        const hash = hashSecret(key);
        const metadata = await keys.create(
            c.get("dashboardUserId"),
            body.data.name,
            hash,
            key.slice(-4),
        );
        if (!metadata)
            return c.json({ ok: false, error: "key_limit_reached" }, 409);
        // So a new key's first request also works while lookups are throttled.
        known.remember(hash);
        return c.json({ ok: true, key, metadata }, 201);
    });
    app.post(
        BASE + "/:id/revoke",
        guard,
        session,
        throttle,
        limit,
        csrf,
        async (c) => {
            const id = c.req.param("id");
            if (!revoke.safeParse(await c.req.json()).success)
                return c.json({ ok: false, error: "bad_request" }, 400);
            if (
                !id ||
                !isUuid(id) ||
                !(await keys.revoke(c.get("dashboardUserId"), id))
            )
                return c.json({ ok: false, error: "not_found" }, 404);
            return c.json({ ok: true });
        },
    );
    return app;
}
