// The partner page's JSON API (/partner, public/partner.js): pairing two
// accounts as meal-planning partners, renaming the partner, disconnecting.
//
//   GET  /api/dashboard/partner                 who the partner is, and any live invite
//   POST /api/dashboard/partner/invite          { name }: a new invite link's token
//   POST /api/dashboard/partner/invite/cancel   {}
//   POST /api/dashboard/partner/preview         { token }: who sent an invite
//   POST /api/dashboard/partner/accept          { token, name }: pairs the two accounts
//   POST /api/dashboard/partner/rename          { name, since }
//   POST /api/dashboard/partner/seen            {}: the new partner has been shown
//   POST /api/dashboard/partner/disconnect      { since }
//
// `since` is the pairing the page was showing, as the GET gave it. A tab left
// open can be showing an earlier partner than the current one; then nothing is
// changed and the answer is partner_changed.
//
// Same session, limiter, envelope and one log line per call as
// src/dashboard-api.ts. Unlike the dashboard's reads these change things, so
// every POST must also be same-origin (isSameOriginRequest, the check
// /dashboard/logout makes) and carry the `csrf` GET /api/dashboard/session
// handed the page; either missing is a 403 `forbidden`. On top of the
// dashboard's error codes: invalid_invite (404; expired, used and unknown are
// one answer), own_invite (409), already_paired (409), partner_changed (409),
// invalid_name (400).
//
// The raw invite token is in the create response and in POST bodies only,
// never in a URL this server sees. The log line carries no token, name or id:
// a store failure's message goes through logText first.
import { Hono, type Context, type MiddlewareHandler, type Next } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
    dashboardCsrfMatches,
    dashboardSession,
    isSameOriginRequest,
} from "./dashboard-auth.js";
import { newErrorRef } from "./errors.js";
import {
    checkDashboardRateLimit,
    checkPartnerWriteRateLimit,
    type RateLimitResult,
} from "./rate-limit.js";
import {
    AlreadyPairedError,
    acceptPartnerInvite,
    cancelPartnerInvite,
    cleanPartnerName,
    createPartnerInvite,
    disconnectPartner,
    getPartner,
    getPartnerInvite,
    markPartnerSeen,
    previewPartnerInvite,
    renamePartner,
} from "./supabase.js";

const BASE = "/api/dashboard/partner";

/** A name, a token and a csrf value, with room for JSON escapes. */
export const PARTNER_BODY_MAX_BYTES = 4096;

// newOpaqueToken()'s shape: anything else cannot be an invite, and is refused
// without a database read.
const INVITE_TOKEN = /^[A-Za-z0-9_-]{43}$/;

export type PartnerErrorCode =
    | "unauthenticated"
    | "forbidden"
    | "bad_request"
    | "invalid_name"
    | "invalid_invite"
    | "own_invite"
    | "already_paired"
    | "partner_changed"
    | "rate_limited"
    | "unavailable"
    | "server_error";

const STATUS = {
    unauthenticated: 401,
    forbidden: 403,
    bad_request: 400,
    invalid_name: 400,
    invalid_invite: 404,
    own_invite: 409,
    already_paired: 409,
    partner_changed: 409,
    rate_limited: 429,
    unavailable: 503,
    server_error: 500,
} as const satisfies Record<PartnerErrorCode, number>;

const MESSAGES = {
    forbidden: "Reload the partner page and try again.",
    invalid_name: "A name needs 1 to 40 characters.",
    invalid_invite: "This invite link is not valid or has expired.",
    own_invite: "This is your own invite link.",
    already_paired: "You already have a meal partner.",
    partner_changed:
        "Your meal partner has changed since this page was opened. Nothing was changed.",
    unavailable:
        "Nutrition MCP could not reach your data just now. Try again in a minute.",
    server_error: "Something went wrong on the Nutrition MCP server.",
} as const;

// What a response the session middleware answered (without the note) means.
const SESSION_STATUS_RESULT: Record<number, PartnerErrorCode> = {
    401: "unauthenticated",
    429: "rate_limited",
    503: "unavailable",
};

const API_HEADERS = { "Cache-Control": "private, no-store" } as const;

type Route =
    | "partner"
    | "partner-invite"
    | "partner-invite-cancel"
    | "partner-preview"
    | "partner-accept"
    | "partner-rename"
    | "partner-seen"
    | "partner-disconnect";

interface CallNote {
    result: string;
    ref?: string;
    error?: string;
}

type Env = {
    Variables: {
        dashboardUserId: string;
        partnerNote: CallNote;
        partnerBody: Record<string, unknown>;
    };
};

/** A refusal with its own code; anything else a handler throws is a 500. */
class Refusal extends Error {
    constructor(
        readonly code: PartnerErrorCode,
        message: string,
    ) {
        super(message);
    }
}

function refuse(code: keyof typeof MESSAGES): Refusal {
    return new Refusal(code, MESSAGES[code]);
}

/** Thrown around a store call, so a database failure (`unavailable`, retry
 *  later) is told apart from a bug (`server_error`). */
class Unavailable extends Error {
    constructor(readonly inner: unknown) {
        super(inner instanceof Error ? inner.message : String(inner));
    }
}

async function io<T>(p: Promise<T>): Promise<T> {
    try {
        return await p;
    } catch (err) {
        // Not a failure: the store's answer to an invite from someone paired.
        if (err instanceof AlreadyPairedError) throw refuse("already_paired");
        throw new Unavailable(err);
    }
}

/** An error's message as it may be logged: long opaque runs (ids, tokens,
 *  hashes) are blanked, and one that repeats a name from the request is cut to
 *  the store's own words before the first colon. */
function logText(err: unknown, body: Record<string, unknown> = {}): string {
    let text = err instanceof Error ? err.message : String(err);
    const raw = typeof body.name === "string" ? body.name.trim() : "";
    const names = [raw, cleanPartnerName(raw) ?? ""].filter((n) => n !== "");
    if (names.some((n) => text.includes(n)))
        text = /^Failed to [a-z ]+(?=:)/.exec(text)?.[0] ?? "error withheld";
    return text.replace(/[A-Za-z0-9_-]{36,}/g, "[redacted]").slice(0, 500);
}

function logLine(route: Route, note: CallNote): string {
    let line = `[dashboard] route=${route} result=${note.result}`;
    if (note.ref) line += ` ref=${note.ref}`;
    if (note.error !== undefined) line += `: ${JSON.stringify(note.error)}`;
    return line;
}

function fail(
    c: Context<Env>,
    error: PartnerErrorCode,
    message: string,
    extra: { ref?: string; headers?: Record<string, string> } = {},
) {
    c.get("partnerNote").result = error;
    const body: Record<string, unknown> = { ok: false, error, message };
    if (extra.ref) body.ref = extra.ref;
    return c.json(body, STATUS[error], { ...API_HEADERS, ...extra.headers });
}

function rateLimited(c: Context<Env>, r: RateLimitResult) {
    const after = r.retryAfterSeconds ?? 60;
    return fail(
        c,
        "rate_limited",
        `Too many requests. Try again in ${after} seconds.`,
        { headers: { "Retry-After": String(after) } },
    );
}

function failFromError(c: Context<Env>, err: unknown) {
    if (err instanceof Refusal) return fail(c, err.code, err.message);
    const ref = newErrorRef();
    const note = c.get("partnerNote");
    note.ref = ref;
    const down = err instanceof Unavailable;
    note.error = logText(down ? err.inner : err, c.get("partnerBody"));
    const code = down ? "unavailable" : "server_error";
    return fail(c, code, `${MESSAGES[code]} (ref ${ref})`, {
        ref,
        ...(down ? { headers: { "Retry-After": "30" } } : {}),
    });
}

/** The src/db/partners.ts calls the routes make, injectable for tests. */
export interface PartnerStore {
    getPartner: typeof getPartner;
    getPartnerInvite: typeof getPartnerInvite;
    createPartnerInvite: typeof createPartnerInvite;
    cancelPartnerInvite: typeof cancelPartnerInvite;
    previewPartnerInvite: typeof previewPartnerInvite;
    acceptPartnerInvite: typeof acceptPartnerInvite;
    renamePartner: typeof renamePartner;
    markPartnerSeen: typeof markPartnerSeen;
    disconnectPartner: typeof disconnectPartner;
}

const supabaseStore: PartnerStore = {
    getPartner,
    getPartnerInvite,
    createPartnerInvite,
    cancelPartnerInvite,
    previewPartnerInvite,
    acceptPartnerInvite,
    renamePartner,
    markPartnerSeen,
    disconnectPartner,
};

export interface PartnerApiDeps {
    /** The session check: sets `dashboardUserId` or answers 401 itself.
     *  Defaults to the real cookie session. */
    session?: MiddlewareHandler;
    store?: Partial<PartnerStore>;
    rateLimit?: (userId: string) => RateLimitResult;
    /** The POSTs' own limiter, checked after `rateLimit`. Defaults to
     *  checkPartnerWriteRateLimit. */
    writeRateLimit?: (userId: string) => RateLimitResult;
}

function requireName(body: Record<string, unknown>): string {
    const name = cleanPartnerName(body.name);
    if (name === null) throw refuse("invalid_name");
    return name;
}

/** The pairing the page was showing. The store compares it under the pair's
 *  lock, so a re-pairing in between cannot slip past. */
function requireSince(body: Record<string, unknown>): string {
    if (typeof body.since !== "string")
        throw new Refusal("bad_request", "since must be a string.");
    return body.since;
}

function requireToken(body: Record<string, unknown>): string {
    if (typeof body.token !== "string" || !INVITE_TOKEN.test(body.token))
        throw refuse("invalid_invite");
    return body.token;
}

const INVITE_REFUSAL = {
    invalid: "invalid_invite",
    own: "own_invite",
    already_paired: "already_paired",
} as const;

export function createPartnerRouter(deps: PartnerApiDeps = {}) {
    const router = new Hono<Env>();
    const session = (deps.session ??
        dashboardSession()) as MiddlewareHandler<Env>;
    const store: PartnerStore = { ...supabaseStore, ...deps.store };
    const rateLimit = deps.rateLimit ?? checkDashboardRateLimit;
    const writeRateLimit = deps.writeRateLimit ?? checkPartnerWriteRateLimit;

    // One log line per call, written after the response is built.
    const logged = (route: Route) => async (c: Context<Env>, next: Next) => {
        const note: CallNote = { result: "server_error" };
        c.set("partnerNote", note);
        try {
            await next();
        } finally {
            // The session middleware answers 401, 503 and 429 itself,
            // without the note: read its code off the status.
            if (note.result === "server_error") {
                const fromStatus = SESSION_STATUS_RESULT[c.res.status];
                if (fromStatus) note.result = fromStatus;
            }
            const line = logLine(route, note);
            if (note.result === "ok") console.log(line);
            else console.warn(line);
        }
    };

    const limited =
        (check: (userId: string) => RateLimitResult) =>
        async (c: Context<Env>, next: Next) => {
            const r = check(c.get("dashboardUserId"));
            if (!r.allowed) return rateLimited(c, r);
            await next();
        };

    // Before the session lookup: a cross-site post costs no database read.
    const sameOrigin = async (c: Context<Env>, next: Next) => {
        if (!isSameOriginRequest(c))
            return fail(c, "forbidden", MESSAGES.forbidden);
        await next();
    };

    const smallBody = bodyLimit({
        maxSize: PARTNER_BODY_MAX_BYTES,
        onError: (c: Context<Env>) => {
            c.get("partnerNote").result = "bad_request";
            return c.json(
                {
                    ok: false,
                    error: "bad_request",
                    message: "The request body is too large.",
                },
                413,
                API_HEADERS,
            );
        },
    });

    // The JSON body, once its csrf matches the session cookie.
    const jsonBody = async (c: Context<Env>, next: Next) => {
        const type = (c.req.header("content-type") ?? "").toLowerCase();
        let body: unknown;
        if (type.split(";")[0]!.trim() === "application/json") {
            try {
                body = await c.req.json();
            } catch {
                body = undefined;
            }
        }
        if (typeof body !== "object" || body === null || Array.isArray(body))
            return fail(c, "bad_request", "The body must be a JSON object.");
        const fields = body as Record<string, unknown>;
        if (!dashboardCsrfMatches(c, fields.csrf))
            return fail(c, "forbidden", MESSAGES.forbidden);
        c.set("partnerBody", fields);
        await next();
    };

    /** Runs a route and answers with what it returns, or its refusal. */
    const answer =
        (
            run: (
                userId: string,
                body: Record<string, unknown>,
            ) => Promise<Record<string, unknown> | void>,
        ) =>
        async (c: Context<Env>) => {
            try {
                const result = await run(
                    c.get("dashboardUserId"),
                    c.get("partnerBody"),
                );
                c.get("partnerNote").result = "ok";
                return c.json({ ok: true, ...result }, 200, API_HEADERS);
            } catch (err) {
                return failFromError(c, err);
            }
        };

    const post = (
        path: string,
        route: Route,
        run: Parameters<typeof answer>[0],
    ) =>
        router.post(
            `${BASE}/${path}`,
            logged(route),
            sameOrigin,
            session,
            limited(rateLimit),
            limited(writeRateLimit),
            smallBody,
            jsonBody,
            answer(run),
        );

    router.get(
        BASE,
        logged("partner"),
        session,
        limited(rateLimit),
        answer(async (userId) => {
            const [partner, invite] = await io(
                Promise.all([
                    store.getPartner(userId),
                    store.getPartnerInvite(userId),
                ]),
            );
            return {
                partner: partner && {
                    name: partner.name,
                    since: partner.since,
                    isNew: !partner.seen,
                },
                // Nobody can accept one while the user has a partner.
                invite:
                    partner || !invite ? null : { expiresAt: invite.expiresAt },
            };
        }),
    );

    post("invite", "partner-invite", async (userId, body) => {
        const name = requireName(body);
        const { token, expiresAt } = await io(
            store.createPartnerInvite(userId, name),
        );
        return { token, expiresAt };
    });

    post("invite/cancel", "partner-invite-cancel", (userId) =>
        io(store.cancelPartnerInvite(userId)),
    );

    post("preview", "partner-preview", async (userId, body) => {
        const preview = await io(
            store.previewPartnerInvite(requireToken(body), userId),
        );
        if (preview.status !== "ok")
            throw refuse(INVITE_REFUSAL[preview.status]);
        return {
            inviterName: preview.inviterName,
            expiresAt: preview.expiresAt,
        };
    });

    post("accept", "partner-accept", async (userId, body) => {
        const token = requireToken(body);
        const name = requireName(body);
        const status = await io(store.acceptPartnerInvite(token, userId, name));
        if (status !== "ok") throw refuse(INVITE_REFUSAL[status]);
    });

    post("rename", "partner-rename", async (userId, body) => {
        const name = requireName(body);
        const since = requireSince(body);
        const status = await io(store.renamePartner(userId, name, since));
        if (status === "changed") throw refuse("partner_changed");
        if (status === "none")
            throw new Refusal("bad_request", "No meal partner is connected.");
    });

    post("seen", "partner-seen", (userId) => io(store.markPartnerSeen(userId)));

    post("disconnect", "partner-disconnect", async (userId, body) => {
        const status = await io(
            store.disconnectPartner(userId, requireSince(body)),
        );
        // "none", already disconnected, is what was asked for.
        if (status === "changed") throw refuse("partner_changed");
    });

    return router;
}
