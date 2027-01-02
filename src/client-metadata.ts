// OAuth Client ID Metadata Documents (CIMD): a client whose client_id is an
// https URL it controls, where a small JSON document lists its redirect URIs.
// Such a client never registers, so it has no oauth_clients row.
// https://datatracker.ietf.org/doc/draft-ietf-oauth-client-id-metadata-document/
//
// The document is read only at GET /authorize, where it decides which
// redirect URIs the client may use. /token never fetches it: a code and a
// refresh token are bound to the client_id string, and the redirect and PKCE
// checks compare against what /authorize stored. A connected user therefore
// stays connected while the vendor's site is down, and /token gives nobody a
// second way to make this server send requests.
import { parseRedirectUri } from "./oauth-validate.js";
import {
    SafeFetchError,
    fetchPublicJson,
    parseFetchableUrl,
    type FetchFailure,
    type FetchedJson,
} from "./public-fetch.js";

// Whether a client_id names a metadata document. Everything else (the UUIDs
// /register mints, the legacy env client, the built-in ids) is not an https
// URL, so the two kinds cannot collide.
export function isClientMetadataUrl(clientId: string): boolean {
    return parseFetchableUrl(clientId) !== null;
}

export type MetadataProblem =
    | "not_an_object"
    | "client_id_mismatch"
    | "missing_client_name"
    | "has_client_secret"
    | "no_public_auth_method"
    | "no_authorization_code_grant"
    | "no_code_response_type"
    | "no_usable_redirect_uri";

export type ValidatedMetadata =
    | { ok: true; redirectUris: string[] }
    | { ok: false; reason: MetadataProblem };

function strings(value: unknown): string[] {
    return Array.isArray(value)
        ? value.filter((v): v is string => typeof v === "string")
        : [];
}

// Can this client sign in without authenticating at /token? The plural field
// wins when present (ChatGPT's singular one says private_key_jwt while its
// plural one also lists none), then the singular, and a document with neither
// means "none", not RFC 7591's client_secret_basic. A client that offers only
// private_key_jwt is refused: treating it as public would skip the
// authentication it asks for.
function allowsPublicClient(meta: Record<string, unknown>): boolean {
    const many = meta.token_endpoint_auth_methods_supported;
    if (many !== undefined) return strings(many).includes("none");
    const one = meta.token_endpoint_auth_method;
    return one === undefined || one === "none";
}

// Values this server does not implement are ignored rather than refused:
// Claude lists the jwt-bearer grant and VS Code device_code.
function lists(value: unknown, wanted: string): boolean {
    return value === undefined || strings(value).includes(wanted);
}

// `reason` is a fixed word, safe to log.
export function validateClientMetadata(
    json: unknown,
    clientId: string,
): ValidatedMetadata {
    const no = (reason: MetadataProblem): ValidatedMetadata => ({
        ok: false,
        reason,
    });
    if (!json || typeof json !== "object" || Array.isArray(json)) {
        return no("not_an_object");
    }
    const meta = json as Record<string, unknown>;
    // Byte for byte: this is what proves whoever controls the URL wrote it.
    if (meta.client_id !== clientId) return no("client_id_mismatch");
    // Required by the MCP spec. Never shown or logged: it is the client's own
    // claim, like a registered client_name.
    if (typeof meta.client_name !== "string" || meta.client_name === "") {
        return no("missing_client_name");
    }
    if (meta.client_secret !== undefined) return no("has_client_secret");
    if (!allowsPublicClient(meta)) return no("no_public_auth_method");
    if (!lists(meta.grant_types, "authorization_code")) {
        return no("no_authorization_code_grant");
    }
    if (!lists(meta.response_types, "code")) return no("no_code_response_type");
    // An entry that breaks our redirect rules is dropped, not fatal: one
    // unusual URI added by a vendor would otherwise stop sign-in for all its
    // users, and /authorize only accepts a URI that matches a kept one.
    const redirectUris = strings(meta.redirect_uris).filter(
        (uri) => parseRedirectUri(uri).ok,
    );
    if (redirectUris.length === 0) return no("no_usable_redirect_uri");
    return { ok: true, redirectUris };
}

// A document is reused for at least this long whatever its headers say. VS
// Code sends no-store and Antigravity max-age=0, and every language switch on
// the login page re-enters /authorize. The draft allows limiting how often a
// document is fetched.
export const CACHE_FLOOR_MS = 60_000;
export const CACHE_CEILING_MS = 24 * 60 * 60_000;
// With no Cache-Control lifetime at all.
export const CACHE_DEFAULT_MS = 5 * 60_000;
// How long past its lifetime a good copy may stand in while the document
// cannot be reached, unless its headers forbid stale use.
export const STALE_MS = 24 * 60 * 60_000;
export const CACHE_MAX_ENTRIES = 500;
// Fetches in flight. The per-IP cap keeps one caller pointing at slow servers
// from filling the global one and blocking everyone's sign-in. There is no
// per-host cap on purpose: junk URLs on claude.ai would use up Claude's.
export const MAX_FETCHES_PER_IP = 2;
export const MAX_FETCHES = 20;

interface CacheLifetime {
    freshMs: number;
    staleMs: number;
}

export function cacheLifetime(header: string | undefined): CacheLifetime {
    const directives = new Map(
        (header ?? "").split(",").map((part): [string, string] => {
            const [name = "", value = ""] = part
                .trim()
                .toLowerCase()
                .split("=");
            return [name, value.replaceAll('"', "")];
        }),
    );
    const has = (...names: string[]) => names.some((n) => directives.has(n));
    if (has("no-store", "no-cache", "private")) {
        return { freshMs: CACHE_FLOOR_MS, staleMs: 0 };
    }
    const maxAge = directives.get("max-age") ?? "";
    const wanted = /^\d+$/.test(maxAge)
        ? Number(maxAge) * 1000
        : CACHE_DEFAULT_MS;
    return {
        freshMs: Math.min(Math.max(wanted, CACHE_FLOOR_MS), CACHE_CEILING_MS),
        staleMs: has("must-revalidate") ? 0 : STALE_MS,
    };
}

export type ClientMetadataResult =
    | { ok: true; redirectUris: string[] }
    // `temporary`: the document could not be read just now, as opposed to
    // being read and found unusable.
    | {
          ok: false;
          temporary: boolean;
          reason: MetadataProblem | FetchFailure | "busy";
      };

// `ip` is the caller's, for the per-IP cap.
export type ClientMetadataResolver = (
    clientId: string,
    ip: string,
) => Promise<ClientMetadataResult>;

export interface ClientMetadataDeps {
    fetchJson?: (url: URL) => Promise<FetchedJson>;
    now?: () => number;
}

// What the server answered with is the document's own fault; anything else
// may pass by itself. A 5xx lands in bad_status, which is why that one counts
// as temporary too.
const DOCUMENT_FAULTS: ReadonlySet<FetchFailure> = new Set<FetchFailure>([
    "bad_content_type",
    "bad_encoding",
    "too_large",
    "bad_json",
]);

interface CacheEntry {
    redirectUris: string[];
    freshUntil: number;
    staleUntil: number;
}

// In memory and per process, like rate-limit.ts and token-cache.ts: losing it
// costs a fetch.
export function createClientMetadataResolver(
    deps: ClientMetadataDeps = {},
): ClientMetadataResolver {
    const fetchJson = deps.fetchJson ?? ((url: URL) => fetchPublicJson(url));
    const now = deps.now ?? Date.now;
    // Least recently used first: a hit is re-inserted at the end.
    const cache = new Map<string, CacheEntry>();
    const pending = new Map<string, Promise<ClientMetadataResult>>();
    const perIp = new Map<string, number>();
    let fetching = 0;

    function remember(clientId: string, entry: CacheEntry) {
        cache.delete(clientId);
        cache.set(clientId, entry);
        if (cache.size > CACHE_MAX_ENTRIES) {
            cache.delete(cache.keys().next().value!);
        }
    }

    function cached(clientId: string, until: "freshUntil" | "staleUntil") {
        const entry = cache.get(clientId);
        if (!entry || entry[until] <= now()) return null;
        remember(clientId, entry);
        return { ok: true as const, redirectUris: entry.redirectUris };
    }

    async function load(clientId: string): Promise<ClientMetadataResult> {
        let fetched: FetchedJson;
        try {
            fetched = await fetchJson(new URL(clientId));
        } catch (err) {
            if (!(err instanceof SafeFetchError)) throw err;
            return {
                ok: false,
                temporary: !DOCUMENT_FAULTS.has(err.reason),
                reason: err.reason,
            };
        }
        const checked = validateClientMetadata(fetched.json, clientId);
        if (!checked.ok) return { ...checked, temporary: false };
        const { freshMs, staleMs } = cacheLifetime(fetched.cacheControl);
        const freshUntil = now() + freshMs;
        remember(clientId, {
            redirectUris: checked.redirectUris,
            freshUntil,
            staleUntil: freshUntil + staleMs,
        });
        return checked;
    }

    async function loadWithinCaps(
        clientId: string,
        ip: string,
    ): Promise<ClientMetadataResult> {
        const mine = perIp.get(ip) ?? 0;
        if (fetching >= MAX_FETCHES || mine >= MAX_FETCHES_PER_IP) {
            return { ok: false, temporary: true, reason: "busy" };
        }
        fetching++;
        perIp.set(ip, mine + 1);
        try {
            return await load(clientId);
        } finally {
            fetching--;
            const left = perIp.get(ip)! - 1;
            if (left > 0) perIp.set(ip, left);
            else perIp.delete(ip);
        }
    }

    return async (clientId, ip) => {
        const fresh = cached(clientId, "freshUntil");
        if (fresh) return fresh;
        let work = pending.get(clientId);
        if (!work) {
            work = loadWithinCaps(clientId, ip).finally(() =>
                pending.delete(clientId),
            );
            pending.set(clientId, work);
        }
        const result = await work;
        if (result.ok) return result;
        // A failure is never cached. One that may pass keeps the last good
        // copy; an unusable document drops it.
        if (result.temporary) return cached(clientId, "staleUntil") ?? result;
        cache.delete(clientId);
        return result;
    };
}
