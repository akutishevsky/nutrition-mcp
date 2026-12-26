import { PERSONAL_KEY_PREFIX } from "./token-hash.js";
import { isIP } from "node:net";
import type { Context, Next } from "hono";
import { getUserIdByToken } from "./supabase.js";
import { maskIp } from "./net.js";
import { resourceMetadataUrl } from "./discovery.js";
import { getBaseUrl } from "./url.js";
import { HEALTH_SYNC_TOKEN_PREFIX } from "./health-sync.js";
import { DASHBOARD_SESSION_PREFIX } from "./dashboard-client.js";

// Declare the context variables this middleware sets. Without it, c.get/c.set on
// an untyped `new Hono()` app types its keys as `never`, so index.ts cannot read
// suppressAccessLog.
declare module "hono" {
    interface ContextVariableMap {
        userId: string;
        accessToken: string;
        suppressAccessLog: boolean;
        // The protocol era /mcp actually negotiated for this request, set by
        // handleMcp and read by the access log in index.ts. Optional: requests
        // refused before the SDK builds a server never carry one.
        mcpEra: "legacy" | "modern";
        // Sanitized "name/version" of the MCP client, when the protocol carried
        // it. Modern requests carry it in the envelope every time; 2025-era
        // requests only on `initialize`.
        mcpClient: string;
    }
}
import {
    checkRateLimit,
    checkAuthRateLimit,
    noteAuthFailure,
    clearAuthFailures,
    getBanState,
} from "./rate-limit.js";

// Client IP for rate limiting and for the masked address in log lines.
// DigitalOcean App Platform, where production runs, puts it in do-connecting-ip:
// https://docs.digitalocean.com/support/where-can-i-find-the-client-ip-address-of-a-request-connecting-to-my-app/
// When that header is missing or is not a single valid IP (another proxy), this
// is best effort: the first entry of x-forwarded-for, then x-real-ip. "unknown"
// only applies when no proxy header is present (e.g. direct local requests), in
// which case those callers share a single bucket — acceptable since production
// always sits behind the proxy.
export function getClientIp(c: Context): string {
    const connectingIp = c.req.header("do-connecting-ip")?.trim();
    if (connectingIp && isIP(connectingIp)) return connectingIp;
    const forwardedFor = c.req.header("x-forwarded-for");
    if (forwardedFor) {
        const first = forwardedFor.split(",")[0]?.trim();
        if (first) return first;
    }
    return c.req.header("x-real-ip")?.trim() || "unknown";
}

// Count one failed authentication against the client IP. Shared by /mcp's
// bearer check and the Apple Health sync API (src/health-sync-routes.ts), so a
// client failing on either is shed by the same ban.
export function recordAuthFailure(c: Context): void {
    const ip = getClientIp(c);
    const ban = noteAuthFailure(ip);
    // Reaching here means the ban guard let the request through, so a banned
    // result is necessarily a *newly* tripped ban — log the transition once
    // rather than on every suppressed request that follows.
    if (ban.banned) {
        console.log(
            `[ban] ${maskIp(ip)} repeated auth failures on ${c.req.path} — shedding for ${ban.retryAfterSeconds}s`,
        );
    }
}

// Personal keys are never OAuth credentials. A misconfigured integration
// retrying one must not ban other MCP clients on its network.
function rejectUnauthenticated(
    c: Context,
    error: "unauthorized" | "invalid_token",
    description: string,
) {
    if (
        !c.req
            .header("Authorization")
            ?.startsWith("Bearer " + PERSONAL_KEY_PREFIX)
    )
        recordAuthFailure(c);

    c.header(
        "WWW-Authenticate",
        `Bearer resource_metadata="${resourceMetadataUrl(getBaseUrl(c))}"`,
    );
    return c.json({ error, error_description: description }, 401);
}

// No audience check here, deliberately: this server protects exactly one
// resource (mcpResourceUrl), and /authorize refuses any RFC 8707 `resource`
// that is not it, so every token it issues is implicitly audience-bound to
// /mcp. A second protected resource would need the code's `resource` carried
// onto the token and checked here.
export const authenticateBearer = async (c: Context, next: Next) => {
    const authHeader = c.req.header("Authorization");

    if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return rejectUnauthenticated(
            c,
            "unauthorized",
            "Bearer token required",
        );
    }

    const token = authHeader.substring(7);

    // An Apple Health sync link token is never an MCP credential. The tables
    // already guarantee that (getUserIdByToken reads oauth_tokens, and link
    // tokens live only in health_sync_links), but refusing the prefix here
    // costs nothing and keeps a phone's token from spending a database
    // round trip at /mcp. The reverse direction is the health-sync router's
    // own prefix check. A web dashboard session cookie value (nmds_) is
    // refused the same way: it lives only in dashboard_sessions, and the
    // dashboard never reads a Bearer header.
    if (
        token.startsWith(PERSONAL_KEY_PREFIX) ||
        token.startsWith(HEALTH_SYNC_TOKEN_PREFIX) ||
        token.startsWith(DASHBOARD_SESSION_PREFIX)
    ) {
        return rejectUnauthenticated(
            c,
            "invalid_token",
            "Token is invalid or expired",
        );
    }

    const lookup = await getUserIdByToken(token);

    if (lookup.status === "unavailable") {
        // We could not verify the token, so this is not the client's fault. A
        // 401 would make it discard a token that may be perfectly good and
        // re-run OAuth, adding /authorize and /token traffic to a database
        // that is already struggling; a 503 leaves its credentials alone. No
        // WWW-Authenticate for the same reason, and no strike: otherwise a
        // Supabase outage would ban every active user and outlast the outage
        // itself. The body is the JSON-RPC envelope the shutdown gate in
        // index.ts uses, so an MCP client has a readable message.
        return c.json(
            {
                jsonrpc: "2.0",
                id: null,
                error: {
                    code: -32000,
                    message: "Unable to verify token right now, retry shortly",
                },
            },
            503,
            { "Retry-After": "5" },
        );
    }

    if (lookup.status === "invalid") {
        return rejectUnauthenticated(
            c,
            "invalid_token",
            "Token is invalid or expired",
        );
    }

    // A success clears the IP's strike count. This is what keeps a shared egress
    // IP — one broken client alongside working ones — from ever accumulating the
    // consecutive failures a ban requires.
    clearAuthFailures(getClientIp(c));

    c.set("accessToken", token);
    c.set("userId", lookup.userId);
    await next();
};

// Sheds clients that have failed authentication many times in a row — in
// practice an abandoned MCP client retrying a dead token indefinitely. Runs
// ahead of authenticateBearer so a banned IP costs one Map lookup instead of a
// token verification, and marks the request so the access log skips it: a single
// stuck client can otherwise outnumber real traffic in the logs by an order of
// magnitude and hide everything worth seeing.
export const banRepeatAuthFailures = async (c: Context, next: Next) => {
    const ban = getBanState(getClientIp(c));
    if (ban.banned) {
        c.set("suppressAccessLog", true);
        c.header("Retry-After", String(ban.retryAfterSeconds ?? 60));
        return c.json(
            {
                error: "rate_limited",
                error_description: `Too many failed authentication attempts. Retry after ${ban.retryAfterSeconds}s.`,
            },
            429,
        );
    }
    await next();
};

// Per-IP rate limiter for the unauthenticated OAuth endpoints, where there is
// no user id yet. Guards against bulk signups and credential stuffing.
export const rateLimitAuth = async (c: Context, next: Next) => {
    const result = checkAuthRateLimit(getClientIp(c));
    c.header("X-RateLimit-Limit", String(result.limit));
    c.header("X-RateLimit-Remaining", String(result.remaining));
    if (!result.allowed) {
        c.header("Retry-After", String(result.retryAfterSeconds ?? 60));
        return c.json(
            {
                error: "rate_limited",
                error_description: `Rate limit exceeded (${result.limit} requests per minute). Retry after ${result.retryAfterSeconds}s.`,
            },
            429,
        );
    }
    await next();
};

export const rateLimit = async (c: Context, next: Next) => {
    const userId = c.get("userId") as string | undefined;
    if (!userId) {
        await next();
        return;
    }
    const result = checkRateLimit(userId);
    c.header("X-RateLimit-Limit", String(result.limit));
    c.header("X-RateLimit-Remaining", String(result.remaining));
    if (!result.allowed) {
        c.header("Retry-After", String(result.retryAfterSeconds ?? 60));
        return c.json(
            {
                error: "rate_limited",
                error_description: `Rate limit exceeded (${result.limit} requests per minute). Retry after ${result.retryAfterSeconds}s.`,
            },
            429,
        );
    }
    await next();
};
