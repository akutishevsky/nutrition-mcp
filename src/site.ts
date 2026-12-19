// The deployment's own public origin. Imports only routes.ts, so modules that
// health-sync-routes.ts itself depends on can read it without a cycle.
import { SITE } from "./routes.js";

/**
 * The origin /start's connect link and /claim's `site` name: where the
 * shortcut opens Safari, and where it sends its link token from then on.
 * Never the request's own host — getBaseUrl trusts x-forwarded-host, and the
 * token's destination must not be decided by a request header. The canonical
 * SITE, unless PUBLIC_BASE_URL names another origin (the dev deploy, local
 * development, a self-hosted fork); a value that is not a bare http(s)
 * origin is ignored.
 */
export function configuredSite(
    env: string | undefined = process.env.PUBLIC_BASE_URL,
): string {
    const raw = env?.trim().replace(/\/+$/, "");
    if (!raw) return SITE;
    try {
        const u = new URL(raw);
        if (
            (u.protocol === "https:" || u.protocol === "http:") &&
            u.origin === raw
        ) {
            return u.origin;
        }
    } catch {
        // fall through
    }
    return SITE;
}
