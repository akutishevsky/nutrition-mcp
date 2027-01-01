import { createPersonalApi, isPersonalApiPath } from "./personal-api.js";
import { createPersonalKeyRouter } from "./personal-key-api.js";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { bodyLimit } from "hono/body-limit";
import {
    createOAuthRouter,
    logTokenCallAnsweredBeforeRouter,
} from "./oauth.js";
import {
    authenticateBearer,
    rateLimit,
    banRepeatAuthFailures,
    getClientIp,
} from "./middleware.js";
import { handleMcp, closeMcpHandler } from "./mcp.js";
import {
    accessLogPath,
    createHealthSyncRouter,
    isHealthSyncPath,
} from "./health-sync-routes.js";
import {
    createDashboardAuthRouter,
    isDashboardPath,
    readDashboardUserId,
    DashboardSessionThrottledError,
} from "./dashboard-auth.js";
import {
    createDashboardApiRouter,
    createDashboardWidgetRoute,
    WIDGET_CSP,
} from "./dashboard-api.js";
import { createPartnerRouter } from "./partner-api.js";
import { startExportCleanup } from "./export.js";
import { startOAuthCleanup } from "./oauth-cleanup.js";
import {
    getLandingStats,
    getPatreonTokenStore,
    seedPatreonTokensFromEnv,
} from "./supabase.js";
import { getRecentPosts } from "./patreon.js";
import { registerDiscoveryRoutes } from "./discovery.js";
import { registerSecurityTxtRoute } from "./security-txt.js";
import { maskIp } from "./net.js";
import { warmWidgets } from "./widgets.js";
import {
    ALT_PAGES,
    APP_PAGE_ROUTES,
    LOCALES,
    PAGE_ROUTES,
    SIGNED_OUT_APP_PAGES,
    SITE_LOCALES,
    pathFor,
} from "./routes.js";
import { createTtlCache } from "./ttl-cache.js";
import { createStarCounter } from "./github-stars.js";
import { isHttpsRequest } from "./url.js";
import { readPublicText } from "./public-site.js";
import {
    VERSIONED_ASSETS,
    createAssetHandler,
    createFontHandler,
    ifNoneMatchHits,
    type VersionedAsset,
} from "./asset-version.js";

const app = new Hono();

// Access log — records every non-health HTTP request (method, path, status,
// duration, masked client subnet) so traffic that never reaches a tool handler
// — and is therefore invisible to tool analytics — is still attributable in the
// runtime logs: unauthenticated /mcp probes (401), rate-limited hits (429),
// OAuth discovery crawls, vuln scanners. Registered first so it runs outermost
// and observes the final response status. /health is skipped to keep the
// platform's frequent health checks from evicting real traffic from the buffer.
// Requests from IPs banned for repeated auth failures are skipped too — they are
// announced once by a [ban] line and would otherwise dominate the log.
app.use("*", async (c, next) => {
    const path = new URL(c.req.url).pathname;
    if (path === "/health") return next();
    const start = performance.now();
    await next();
    if (c.get("suppressAccessLog")) return;
    const ms = Math.round(performance.now() - start);
    const ip = maskIp(getClientIp(c));
    // /mcp serves two protocol eras from one endpoint, and the only way to know
    // when the 2025-11-25 leg can be retired is to count who still uses it.
    // handleMcp publishes the era the SDK actually negotiated (not a guess from
    // headers); requests refused before the factory runs carry none, and simply
    // omit the field.
    const era = c.get("mcpEra");
    // Which client is on which era. The era alone cannot tell a Claude surface
    // from a third-party MCP client sharing an IP range, and that is the
    // question the legacy retirement actually turns on. Absent when the
    // protocol did not carry it — see the note on mcpClient in middleware.ts.
    const client = c.get("mcpClient");
    // accessLogPath: a health-sync connect link's id is a live pairing
    // secret, and never reaches the log.
    console.log(
        `[req] ${c.req.method} ${accessLogPath(path)} ${c.res.status} ${ms}ms ip=${ip}${era ? ` era=${era}` : ""}${client ? ` client=${client}` : ""}`,
    );
});

// The dashboard's widget cards (src/dashboard-api.ts) are the one thing this
// site lets a page frame: /dashboard embeds each as a sandboxed same-origin
// iframe. The exemption from X-Frame-Options DENY is for the widget HTML
// itself only — a response under the widget prefix that carries the route's
// own WIDGET_CSP (`frame-ancestors 'self'`), i.e. the 200 and its 304. The
// route's 404 and 500 text, and anything else that ends up on that path, get
// DENY and the site CSP like every other response, the dashboard page
// included.
const DASHBOARD_WIDGET_PREFIX = "/dashboard/widget/";
export function isFrameableWidgetResponse(
    path: string,
    res: Response,
): boolean {
    return (
        path.startsWith(DASHBOARD_WIDGET_PREFIX) &&
        res.status < 400 &&
        res.headers.get("Content-Security-Policy") === WIDGET_CSP
    );
}

// The site-wide Content-Security-Policy, set on every response that does not
// choose its own. frame-src 'self': the dashboard's widget iframes.
// default-src 'self' already allowed them; spelled out so the one framing the
// site does is visible in the policy rather than inherited. Fonts and icons
// are self-hosted (public/fonts, the /icons.svg sprite), so style-src and
// font-src name no third-party origin; font-src is 'self' only.
export const SITE_CSP =
    "default-src 'self'; script-src 'self' 'unsafe-inline' https://www.googletagmanager.com https://*.clarity.ms; connect-src 'self' https://www.google-analytics.com https://*.google-analytics.com https://*.analytics.google.com https://analytics.google.com https://www.google.com https://*.googletagmanager.com https://*.clarity.ms https://c.bing.com; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' https://www.googletagmanager.com https://*.clarity.ms https://c.bing.com; frame-src 'self'; frame-ancestors 'none'";

// The Nutrition Wrapped pages' policy: the site's, plus `blob:` images, so the
// page can preview the share card it draws on a canvas (an <img> of the
// canvas PNG's object URL). Still no `data:`. Matched by regex rather than
// "img-src 'self' " so it still applies after scripts/depersonalize.ts strips
// the analytics hosts (leaving "img-src 'self';"). Throws if there is no
// img-src 'self' directive, so a policy change cannot silently drop blob:.
export function buildWrappedCsp(siteCsp: string): string {
    const re = /(^|;\s*)img-src 'self'(?=[\s;]|$)/;
    if (!re.test(siteCsp)) {
        throw new Error("Site CSP has no img-src 'self' directive.");
    }
    return siteCsp.replace(re, "$1img-src 'self' blob:");
}

export const WRAPPED_CSP = buildWrappedCsp(SITE_CSP);

// The landing pages' policy: the site's, plus YouTube's no-cookie player in a
// frame (the demo video, which scripts/landing-script.js loads on click).
// Throws like buildWrappedCsp if there is no frame-src to extend.
export function buildLandingCsp(siteCsp: string): string {
    const re = /(^|;\s*)frame-src 'self'(?=[\s;]|$)/;
    if (!re.test(siteCsp)) {
        throw new Error("Site CSP has no frame-src 'self' directive.");
    }
    return siteCsp.replace(
        re,
        "$1frame-src 'self' https://www.youtube-nocookie.com",
    );
}

export const LANDING_CSP = buildLandingCsp(SITE_CSP);

// Security headers
app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    if (!isFrameableWidgetResponse(new URL(c.req.url).pathname, c.res)) {
        c.header("X-Frame-Options", "DENY");
    }
    if (!c.res.headers.get("Content-Security-Policy")) {
        c.header("Content-Security-Policy", SITE_CSP);
    }
    // A route may choose a laxer policy for itself (the dashboard page sends
    // `same-origin`, so its Sign out form post carries a real Origin).
    if (!c.res.headers.get("Referrer-Policy")) {
        c.header("Referrer-Policy", "no-referrer");
    }
    // HSTS, so a later plain-http visit (or a downgrade on hostile Wi-Fi)
    // never reaches the login page unencrypted. Only on a request that came
    // over https: a browser honours it only there anyway, and sending it to
    // a plain-http localhost would pin the dev machine to https. No
    // `preload` — that needs every subdomain on https for good, and is a
    // separate decision. If Cloudflare's dashboard HSTS is ever switched on,
    // it must send this same value.
    if (isHttpsRequest(c)) {
        c.header(
            "Strict-Transport-Security",
            "max-age=31536000; includeSubDomains",
        );
    }
    // Set on non-production deploys (the dev app) so search engines never
    // index them. A header rather than a robots.txt Disallow: a crawler that
    // is barred from fetching a page never sees its noindex, and can still
    // list the bare URL if something links to it.
    if (process.env.NOINDEX) c.header("X-Robots-Tag", "noindex, nofollow");
});

// Every /token response must never be cached (RFC 6749 §5.1), including the
// ones answered before the request reaches the OAuth router: the body-limit
// 413 and the shutdown gate's 503 below. The router sets the same headers for
// itself (it is also mounted on its own in tests); this covers the app-level
// short circuits. Registered ahead of both so its after-next() runs on theirs,
// which is also where those two get their `[oauth] token …` line: the router
// logs every call it sees, and these are the ones it never does.
app.use("/token", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
    c.header("Pragma", "no-cache");
    await logTokenCallAnsweredBeforeRouter(c);
});

/** The dashboard's JSON API answers `{ ok:false, error, message }` on every
 * failure, including the app-level body-limit 413 and shutdown 503 below. */
const isDashboardApiPath = (path: string) => path.startsWith("/api/dashboard/");

// Body limit
app.use(
    "*",
    bodyLimit({
        maxSize: 1024 * 1024,
        // The Apple Health sync API and the dashboard API answer in their own
        // `ok` envelope, which is what the shortcut and dashboard.js branch
        // on; everything else keeps the flat shape.
        onError: (c) =>
            isHealthSyncPath(new URL(c.req.url).pathname) ||
            isPersonalApiPath(c.req.path) ||
            isDashboardApiPath(new URL(c.req.url).pathname)
                ? c.json(
                      {
                          ok: false,
                          error: "bad_request",
                          message: "The request body is too large.",
                      },
                      413,
                      { "Cache-Control": "private, no-store" },
                  )
                : c.json({ error: "payload_too_large" }, 413),
    }),
);

// CORS. Not on the Apple Health sync paths (isHealthSyncPath): the shortcut
// sends no Origin, the connect and callback pages are top-level navigations,
// and no web page — not even a localhost or ALLOWED_ORIGINS one — has any
// business reading a sync response or a link token cross-origin. Not on the
// dashboard paths (isDashboardPath, the partner page included) either: its
// pages are top-level navigations and its JSON is read by same-origin
// dashboard.js and partner.js with the session cookie, so no other origin may
// read it. Skipping the middleware
// there means no Access-Control-* header is ever sent for them, and a
// preflight simply finds no OPTIONS route.
const corsMiddleware = cors({
    origin: (origin) => {
        if (!origin) return null;
        if (
            origin.match(/^https?:\/\/localhost(:\d+)?$/) ||
            origin.match(/^https?:\/\/127\.0\.0\.1(:\d+)?$/)
        ) {
            return origin;
        }
        const allowed =
            process.env.ALLOWED_ORIGINS?.split(",").map((o) => o.trim()) ?? [];
        return allowed.includes(origin) ? origin : null;
    },
    allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
    // allowHeaders is deliberately omitted so Hono reflects the preflight's
    // Access-Control-Request-Headers verbatim (and appends
    // Vary: Access-Control-Request-Headers). A static list structurally
    // cannot work here: the 2026-07-28 revision defines an open-ended
    // Mcp-Param-* family (sent whenever a tool declares x-mcp-header), and
    // CORS allow-lists match exact names, not prefixes — so a pinned list
    // silently breaks any such tool for browser clients. Reflection adds no
    // exposure in this configuration: `origin` above is a strict allowlist,
    // so only origins we already trust get an Allow-Origin at all, and
    // credentials is false, so no cookies or Authorization are attached by
    // the browser on our behalf.
    exposeHeaders: ["Mcp-Session-Id", "Mcp-Protocol-Version", "Content-Type"],
    credentials: false,
    maxAge: 86400,
});
app.use("*", (c, next) => {
    const path = new URL(c.req.url).pathname;
    return isHealthSyncPath(path) ||
        isPersonalApiPath(path) ||
        isDashboardPath(path)
        ? next()
        : corsMiddleware(c, next);
});

// Shutdown gate. The signal handlers at the bottom of this file flip
// `shuttingDown`, and from that instant every request is refused here — before
// auth, before rate limiting, before any route. This gate, not closeMcpHandler,
// is what makes a deploy clean: closing the SDK handler flips it to "closed"
// while Bun.serve keeps accepting connections, so without the gate every POST
// /mcp in the shutdown window fell through to the onError catch-all as
// {"error":"internal_server_error"} 500 ("This MCP handler has been closed").
// A 500 reads to a connector as a tool failure; 503 + Retry-After reads as
// "this instance is going away, come back" — which is the truth, and on a
// DigitalOcean deploy (SIGTERM) that window hits real users.
// Registered after CORS so the refusal still carries Allow-Origin (a browser
// client sees the 503 rather than an opaque CORS error) and is still access
// logged. OPTIONS preflights never reach it: cors() answers those itself.
let shuttingDown = false;

// Exported for src/index.test.ts. The gate's entire value is WHERE it sits — it
// must run before authenticateBearer and before the /mcp route, which only the
// real `app` can demonstrate. The test flips the flag directly rather than
// calling shutdown(), which would exit the test runner.
export function setShuttingDownForTest(value: boolean): void {
    shuttingDown = value;
}

app.use("*", async (c, next) => {
    if (!shuttingDown) return next();
    const path = new URL(c.req.url).pathname;
    if (path === "/mcp") {
        // /mcp clients speak JSON-RPC, and the flat {"error": …} body used
        // elsewhere in this file is not something an MCP client can surface —
        // it reports a bare transport failure with no reason. Mirror the
        // JSON-RPC error envelope handleMcp's own 405 returns so the client
        // gets a readable message. `id` is null because the body is
        // deliberately not read here; the point of the gate is to answer
        // without doing work.
        return c.json(
            {
                jsonrpc: "2.0",
                id: null,
                error: {
                    code: -32000,
                    message: "Server is shutting down, retry shortly",
                },
            },
            503,
            { "Retry-After": "1" },
        );
    }
    // The Apple Health sync API and the dashboard API answer in their own
    // `ok` envelope, which is what the shortcut and dashboard.js branch on.
    if (
        path.startsWith("/api/v1/health-sync/") ||
        isDashboardApiPath(path) ||
        isPersonalApiPath(path)
    ) {
        return c.json(
            {
                ok: false,
                error: "unavailable",
                message: "Nutrition MCP is restarting. Try again in a moment.",
            },
            503,
            { "Retry-After": "1", "Cache-Control": "private, no-store" },
        );
    }
    // /health is gated too, on purpose: a health check that starts failing is
    // how the platform's load balancer learns to stop routing here, which is
    // exactly what draining wants. Everything else (landing page, OAuth,
    // /api/stats) gets the flat {"error": …} shape the 413 and 500 responses
    // in this file already use.
    return c.json({ error: "shutting_down" }, 503, { "Retry-After": "1" });
});

// OAuth discovery metadata (MCP spec requirement) — protected-resource and
// authorization-server documents, served at the root and at the path-folded
// variants clients derive from the /mcp endpoint. See src/discovery.ts.
registerDiscoveryRoutes(app);

// RFC 9116 security contact (+ /security.txt redirect). See src/security-txt.ts.
registerSecurityTxtRoute(app);

// Glama connector ownership verification. Glama polls this file and matches the
// maintainer email against the Glama account email to claim the listing.
app.get("/.well-known/glama.json", (c) => {
    return c.json({
        $schema: "https://glama.ai/mcp/schemas/connector.json",
        maintainers: [{ email: "akutishevsky@gmail.com" }],
    });
});

// OAuth routes
app.route("/", createOAuthRouter());

// Apple Health sync: the shortcut's JSON API under /api/v1/health-sync/ and
// the two pages the pairing flow opens in Safari (src/health-sync-routes.ts).
// Its own auth (link tokens, never OAuth access tokens), rate limits and
// error envelope; every handler catches its own errors, so none reaches
// onError below.
app.route("/", createHealthSyncRouter());

// Web dashboard (src/dashboard-auth.ts, src/dashboard-api.ts). Sign-in
// (/dashboard/login, /dashboard/callback), sign-out and /api/dashboard/session;
// the cookie-only JSON API under /api/dashboard/*; and the public widget HTML
// at /dashboard/widget/:key that the page frames. Never Bearer: /mcp does not
// read the session cookie, and these do not read Authorization. The partner
// page's JSON API (src/partner-api.ts) sits under /api/dashboard/partner on the
// same session; its POSTs are the only browser writes besides sign-out.
app.route("/", createDashboardAuthRouter());
app.route("/", createDashboardApiRouter());
app.route("/", createDashboardWidgetRoute());
app.route("/", createPartnerRouter());
app.route("/", createPersonalKeyRouter());
app.route("/", createPersonalApi());

// MCP endpoint (protected). banRepeatAuthFailures runs first so a client stuck
// in a failed-auth retry loop is rejected before any token verification.
app.all(
    "/mcp",
    banRepeatAuthFailures,
    authenticateBearer,
    rateLimit,
    handleMcp,
);

// Aggregate landing-page stats, cached in-memory so page views don't each hit
// the DB. The numbers move slowly, so a stale value for a few minutes is fine.
// The landing page polls this every 5 s to show totals ticking up live, so the
// server-side TTL is the same 5 s: one aggregate RPC per interval at most,
// however many tabs are open. The RPC is a handful of sums over a small table.
// Every other page polls it too, at 60 s, for the "Live stats" nav badge alone
// (public/site.js) — more HTTP, but not more database: the cache is what they
// all land on, and a caller arriving off-tick gets whatever is already there.
const STATS_TTL_MS = 5 * 1000;
const getStats = createTtlCache(STATS_TTL_MS, getLandingStats);

app.get("/api/stats", async (c) => {
    try {
        const { data, stale } = await getStats();
        return c.json(data, 200, {
            // Stale data still moves slowly (see the comment above), so it's
            // worth a short client-side cache too — much shorter than the
            // happy-path TTL, so a real recovery is picked up soon, but a
            // thundering herd during an outage is meaningfully dampened.
            "Cache-Control": stale ? "public, max-age=60" : "public, max-age=5",
        });
    } catch (err) {
        console.error("Failed to load landing stats:", err);
        // Nothing cached at all: a 503 with a short Retry-After, so retrying
        // clients back off instead of hammering this route during an outage.
        return c.json({ error: "stats_unavailable" }, 503, {
            "Retry-After": "30",
        });
    }
});

// Recent public Patreon posts for the landing page's Support section. A
// self-hosted deployment won't have Patreon credentials configured, so this
// degrades to an empty array rather than erroring — the same "optional
// integration, silent no-op" shape as every other credential-gated feature
// here. 1-hour TTL, not /api/stats's 5s: posts change far less often than the
// live totals.
const PATREON_POSTS_TTL_MS = 60 * 60 * 1000;
// Reads the credentials fresh from process.env on every cache-miss (not
// captured once at module scope), matching the pre-extraction behavior and
// keeping the "not configured" gate below the single source of truth for
// whether they're set.
const getPatreonPosts = createTtlCache(PATREON_POSTS_TTL_MS, () =>
    getRecentPosts(getPatreonTokenStore(), {
        clientId: process.env.PATREON_CLIENT_ID ?? "",
        clientSecret: process.env.PATREON_CLIENT_SECRET ?? "",
        campaignId: process.env.PATREON_CAMPAIGN_ID ?? "",
    }),
);

app.get("/api/patreon-posts", async (c) => {
    const clientId = process.env.PATREON_CLIENT_ID;
    const clientSecret = process.env.PATREON_CLIENT_SECRET;
    const campaignId = process.env.PATREON_CAMPAIGN_ID;
    if (!clientId || !clientSecret || !campaignId) {
        return c.json([], 200, { "Cache-Control": "public, max-age=3600" });
    }
    try {
        const { data, stale } = await getPatreonPosts();
        return c.json(data, 200, {
            "Cache-Control": stale
                ? "public, max-age=60"
                : "public, max-age=3600",
        });
    } catch (err) {
        console.error("Failed to load Patreon posts:", err);
        // Nothing cached at all: degrade to the same empty array the
        // "not configured" branch above returns, with a short Cache-Control
        // so an outage doesn't get hammered by clients either.
        return c.json([], 200, { "Cache-Control": "public, max-age=60" });
    }
});

// The project's GitHub star count for the [data-gh-stars] badges site.js
// fills on every page. Fetched server-side (src/github-stars.ts) so no
// visitor's browser contacts GitHub — the privacy policy relies on that.
// `stars` is null until GitHub has answered once; the badge stays hidden.
const getGithubStars = createStarCounter();

app.get("/api/github-stars", async (c) => {
    const stars = await getGithubStars();
    return c.json({ stars }, 200, {
        "Cache-Control":
            stars === null ? "public, max-age=300" : "public, max-age=3600",
    });
});

// Static world-map data (land dot-matrix + projected timezone coords) for the
// landing page. Generated offline; safe to cache aggressively.
app.get("/map-data.json", async (c) => {
    return c.body(await Bun.file("./public/map-data.json").text(), 200, {
        "Content-Type": "application/json",
        "Cache-Control": "public, max-age=86400",
    });
});

// Static images (social card + the "Plugged Apple" icon set). The PNG icons
// are also advertised as the MCP server icon (src/mcp.ts), so their paths are
// public contracts: keep them stable.
for (const name of [
    "og.png",
    "apple-touch-icon.png",
    "icon-192.png",
    "icon-512.png",
]) {
    app.get(`/${name}`, async (c) => {
        return c.body(await Bun.file(`./public/${name}`).arrayBuffer(), 200, {
            "Content-Type": "image/png",
            "Cache-Control": "public, max-age=86400",
        });
    });
}
// The landing page's demo video poster.
app.get("/demo-poster.webp", async (c) => {
    return c.body(
        await Bun.file("./public/demo-poster.webp").arrayBuffer(),
        200,
        {
            "Content-Type": "image/webp",
            "Cache-Control": "public, max-age=86400",
        },
    );
});
app.get("/favicon.svg", async (c) => {
    return c.body(await Bun.file("./public/favicon.svg").text(), 200, {
        "Content-Type": "image/svg+xml",
        "Cache-Control": "public, max-age=86400",
    });
});

// SEO crawl files
app.get("/robots.txt", async (c) => {
    return c.body(await readPublicText("./public/robots.txt"), 200, {
        "Content-Type": "text/plain",
    });
});
app.get("/sitemap.xml", async (c) => {
    return c.body(await readPublicText("./public/sitemap.xml"), 200, {
        "Content-Type": "application/xml",
    });
});
// llms.txt — curated site map for LLMs / AI agents (llmstxt.org). Relevant here
// because this is an MCP server: Anthropic and OpenAI agents are a real referrer.
app.get("/llms.txt", async (c) => {
    return c.body(await readPublicText("./public/llms.txt"), 200, {
        "Content-Type": "text/plain; charset=utf-8",
    });
});

// Landing page
app.get("/", async (c) => {
    return c.html(await readPublicText("./public/index.html"), 200, {
        "Content-Security-Policy": LANDING_CSP,
    });
});

// Privacy Policy
app.get("/privacy", async (c) => {
    return c.html(await readPublicText("./public/privacy.html"));
});
app.get("/privacy/", (c) => c.redirect("/privacy", 301));

// Terms of Service
app.get("/terms", async (c) => {
    return c.html(await readPublicText("./public/terms.html"));
});
app.get("/terms/", (c) => c.redirect("/terms", 301));

// Tools reference — the full list of MCP tools with descriptions and examples.
app.get("/tools", async (c) => {
    return c.html(await readPublicText("./public/tools.html"));
});
app.get("/tools/", (c) => c.redirect("/tools", 301));

// Apple Health sync setup guide (scripts/gen-apple-health.ts) — how to install,
// connect and automate the Nutrition MCP Health shortcut.
app.get("/apple-health", async (c) => {
    return c.html(await readPublicText("./public/apple-health.html"));
});
app.get("/apple-health/", (c) => c.redirect("/apple-health", 301));

// Nutrition Wrapped (scripts/gen-wrapped.ts, public/wrapped.js): a static,
// indexable page with no user data in it; wrapped.js fetches the signed-in
// visitor's year from /api/dashboard/wrapped. Served with WRAPPED_CSP (blob:
// images for the share-card preview), here and in every locale below.
const WRAPPED_SUFFIX = "/wrapped";
app.get(WRAPPED_SUFFIX, async (c) =>
    c.html(await readPublicText("./public/wrapped.html"), 200, {
        "Content-Security-Policy": WRAPPED_CSP,
    }),
);
app.get(`${WRAPPED_SUFFIX}/`, (c) => c.redirect(WRAPPED_SUFFIX, 301));

// SEO comparison / "alternative to X" landing pages. Each targets long-tail
// queries like "myfitnesspal mcp" or "connect myfitnesspal to claude" and is a
// static HTML file under public/alternatives. Kept data-driven so adding a page
// is one entry here plus the file and a sitemap.xml line. ALT_PAGES itself now
// lives in src/routes.ts — a module with no Supabase/side-effecting imports —
// so tests can import it directly instead of regex-scraping it out of this
// file's source text.
for (const [path, file] of Object.entries(ALT_PAGES)) {
    app.get(path, async (c) =>
        c.html(await readPublicText(`./public/${file}`)),
    );
    // Redirect the trailing-slash variant to the canonical no-slash URL so a
    // stray "/myfitnesspal-mcp/" link doesn't 404.
    app.get(`${path}/`, (c) => c.redirect(path, 301));
}

// Every page above, again under each translated locale's /{locale} prefix
// (public/{locale}/... instead of public/...) — same route/redirect shape as
// the ALT_PAGES loop just above. English stays unprefixed at the routes
// already registered above; it's also the x-default hreflang target (see
// scripts/site-partials.ts's localeHead()). Not every locale has every page
// generated yet — a missing file 500s via the error handler below rather
// than silently 404ing, which is deliberate: a locale page that should exist
// but doesn't is a bug to notice, not a page that was never meant to be there.
const PAGE_CSP: Record<string, string> = {
    "": LANDING_CSP,
    [WRAPPED_SUFFIX]: WRAPPED_CSP,
};
for (const locale of LOCALES) {
    for (const [suffix, file] of Object.entries(PAGE_ROUTES)) {
        const path = `/${locale}${suffix}`;
        const csp = PAGE_CSP[suffix];
        const headers: Record<string, string> = csp
            ? { "Content-Security-Policy": csp }
            : {};
        app.get(path, async (c) =>
            c.html(
                await readPublicText(`./public/${locale}/${file}`),
                200,
                headers,
            ),
        );
        app.get(`${path}/`, (c) => c.redirect(path, 301));
    }
}

// Signed-in app pages (APP_PAGE_ROUTES: the dashboard, the partner page), in
// English and every locale. The HTML is a static shell with no user data in
// it, but a signed-out visit is sent to sign-in (302, so the browser never caches the hop) rather
// than shown an empty app: /dashboard/login starts the OAuth flow and comes
// back to this locale's page. noindex as a header too, not only the page's
// meta tag: a crawler that never parses the HTML still sees it, and so does a
// fork that does not set NOINDEX. Referrer-Policy same-origin, not the site's
// no-referrer: under no-referrer a browser sends `Origin: null` on a form post
// (Fetch spec, "append a request Origin header"), and the Sign out form is
// one. Cross-site requests still get no referrer.
//
// SIGNED_OUT_APP_PAGES (the partner page) are served to everyone, with no
// session lookup at all: an invite link's token is in the URL fragment, which
// only the page's script can read, and it must do that before any hop to
// sign-in. partner.js finds out who is signed in from the API.
//
// The shell is read from disk once per locale and kept in memory with its
// ETag. The 200 is `private, no-cache`: the browser may keep the shell but
// must revalidate every time, and the session check runs on every request
// before an If-None-Match can earn a 304 — so a signed-out browser is always
// redirected, never handed its cached copy. The 302, 429 and 503 stay
// `private, no-store`. A missing file is not cached and still throws to
// app.onError (500), exactly as an uncached read did.
const APP_PAGE_HEADERS = {
    "X-Robots-Tag": "noindex, nofollow",
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "same-origin",
} as const;
const APP_PAGE_OK_HEADERS = {
    ...APP_PAGE_HEADERS,
    "Cache-Control": "private, no-cache",
} as const;

export interface AppPageDeps {
    /** False serves the page to signed-out visitors too, without looking the
     * session up. Defaults to true: signed out is a redirect to sign-in. */
    requireSession?: boolean;
    readUserId?: (c: Context) => Promise<string | null>;
    readFile?: (path: string) => Promise<string>;
}

/** The handler behind one locale's app page; exported for its tests. */
export function createAppPageHandler(
    locale: string,
    diskPath: string,
    deps: AppPageDeps = {},
) {
    const readUserId = deps.readUserId ?? ((c) => readDashboardUserId(c));
    const readFile = deps.readFile ?? ((path: string) => Bun.file(path).text());
    const requireSession = deps.requireSession ?? true;
    let cached: { html: string; etag: string } | null = null;
    const load = async () => {
        if (cached) return cached;
        const html = await readFile(diskPath);
        const digest = new Bun.CryptoHasher("sha256")
            .update(html)
            .digest("hex")
            .slice(0, 32);
        cached = { html, etag: `"${digest}"` };
        return cached;
    };
    const serve = async (c: Context) => {
        const { html, etag } = await load();
        const headers = { ...APP_PAGE_OK_HEADERS, ETag: etag };
        if (ifNoneMatchHits(c.req.header("if-none-match"), etag)) {
            return c.body(null, 304, headers);
        }
        return c.html(html, 200, headers);
    };
    return async (c: Context) => {
        if (!requireSession) return serve(c);
        let userId: string | null;
        try {
            userId = await readUserId(c);
        } catch (err) {
            if (err instanceof DashboardSessionThrottledError) {
                console.warn("[dashboard] route=page result=rate_limited");
                return c.text(
                    "Too many requests. Try again in a minute.",
                    429,
                    {
                        ...APP_PAGE_HEADERS,
                        "Retry-After": String(err.retryAfterSeconds),
                    },
                );
            }
            // Never the cause: it can carry a query, and this line is
            // read by people who must not see one. A store outage is not
            // "signed out", so it is not a redirect to sign-in either.
            console.error("[dashboard] route=page result=unavailable");
            return c.text(
                "Nutrition MCP is temporarily unavailable. Try again in a moment.",
                503,
                { ...APP_PAGE_HEADERS, "Retry-After": "5" },
            );
        }
        if (!userId) {
            for (const [k, v] of Object.entries(APP_PAGE_HEADERS))
                c.header(k, v);
            return c.redirect(`/dashboard/login?locale=${locale}`, 302);
        }
        return serve(c);
    };
}

for (const locale of SITE_LOCALES) {
    for (const [suffix, file] of Object.entries(APP_PAGE_ROUTES)) {
        const path = pathFor(locale, suffix);
        const diskPath =
            locale === "en" ? `./public/${file}` : `./public/${locale}/${file}`;
        app.get(
            path,
            createAppPageHandler(locale, diskPath, {
                requireSession: !SIGNED_OUT_APP_PAGES.has(suffix),
            }),
        );
        app.get(`${path}/`, (c) => c.redirect(path, 301));
    }
}

// The shared CSS, the shared site script (theme toggle, header, mobile menu,
// scroll effects), the dashboard's client app, the Wrapped and partner pages'
// scripts and the icon sprite (scripts/gen-icons.ts).
// Every generated page links them as `/styles.css?v=<content hash>`
// (src/asset-version.ts): served from memory with a strong ETag, and cached
// for a year (immutable) only when `v` is the hash of the bytes served here
// and the request came over https.
// Without that, DigitalOcean marked them `private` and Cloudflare re-fetched
// the render-blocking CSS on every navigation.
for (const asset of Object.keys(VERSIONED_ASSETS) as VersionedAsset[]) {
    app.get(asset, createAssetHandler(asset));
}

// The self-hosted fonts (scripts/fetch-fonts.ts). Versioned by file name
// (`<stem>.<hash>.woff2`), so a matching file is immutable over https.
app.get("/fonts/:file", createFontHandler());

// Favicon endpoint
app.get("/favicon.ico", async (c) => {
    try {
        const file = Bun.file("./public/favicon.ico");
        return c.body(await file.arrayBuffer(), 200, {
            "Content-Type": "image/x-icon",
        });
    } catch {
        return c.notFound();
    }
});

// Health check
app.get("/health", (c) => c.text("ok"));

// Error handler
app.onError((_err, c) => {
    console.error("Unhandled error:", _err);
    return c.json({ error: "internal_server_error" }, 500);
});

const port = parseInt(process.env.PORT || "8080");

// Boot side effects run only when this file IS the entrypoint. src/index.test.ts
// imports `app` to pin the shutdown gate's position in the middleware chain, and
// an import must not start the export-sweep interval (which would hit Supabase
// on a timer and hold the test process open) or register signal handlers.
// `bun run src/index.ts` still takes this branch — verified: import.meta.main is
// true for the entrypoint and false under `bun test`.
if (import.meta.main) {
    console.log(`Nutrition MCP server listening on 0.0.0.0:${port}`);

    // Assemble every MCP Apps widget from its source partials up front, so a
    // broken @include/partial fails fast at boot rather than on a client's
    // first tool call.
    await warmWidgets();

    // Periodically delete expired meal-export files from the storage bucket.
    startExportCleanup();

    // Hourly: delete expired OAuth tokens and codes, and client registrations
    // unused for a week (never those from before Phase B; see
    // CLIENT_SWEEP_FLOOR_ISO).
    startOAuthCleanup();

    // Best-effort, one-time: seed patreon_tokens from PATREON_ACCESS_TOKEN /
    // PATREON_REFRESH_TOKEN if set (see seedPatreonTokensFromEnv). Fired
    // without awaiting it — the Patreon strip on the landing page is a
    // nicety, not a dependency the rest of boot needs to come up, and even a
    // slow-but-successful Supabase round trip must not hold up the steps
    // below it (or the server accepting connections). The .catch is only to
    // keep a rejection from surfacing as an unhandled-rejection warning.
    void seedPatreonTokensFromEnv().catch((err) =>
        console.error("Failed to seed Patreon tokens:", err),
    );

    process.on("SIGTERM", () => shutdown("SIGTERM"));
    process.on("SIGINT", () => shutdown("SIGINT"));
}

// Exit cleanly on shutdown signals (e.g. deploys). /mcp is stateless — no
// server-side sessions are held — so the only thing worth sequencing is the
// order of the two steps below.
//
// Setting `shuttingDown` is the load-bearing one: it arms the 503 gate above,
// which is what actually stops new work and what keeps a deploy from serving
// 500s. closeMcpHandler is not a general drain and must not be described as
// one — it aborts only 2026-era exchanges the SDK handler is tracking, so
// legacy-era (2025-11-25) requests in flight are unaffected either way. The
// gate runs first precisely because close() cannot be relied on to cover them.
//
// The 2s bound exists so a single wedged exchange cannot hold the process past
// the platform's grace period and turn a clean stop into a SIGKILL, and the
// .catch is there because a rejected close() would otherwise surface as an
// unhandled rejection on the way out.
function shutdown(signal: string): void {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}, shutting down...`);
    void Promise.race([
        closeMcpHandler(),
        new Promise((r) => setTimeout(r, 2000)),
    ])
        .catch((err) => console.error("Error closing MCP handler:", err))
        .finally(() => process.exit(0));
}
// Exported for src/index.test.ts, which drives the real route table through
// app.request(). Bun serves from the default export below.
export { app };

export default {
    port,
    hostname: "0.0.0.0",
    // Long-lived MCP streams (StreamableHTTP GET/SSE) can idle between events;
    // Bun's 10s default closes them and logs "request timed out after 10
    // seconds". Raise it so legitimate streaming connections aren't severed.
    idleTimeout: 120,
    fetch: app.fetch,
};
