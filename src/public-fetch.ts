// SSRF-safe GET of a small JSON document at a caller-supplied https URL.
//
// The host is resolved once, every address it resolves to must be public, and
// the socket is opened to that address itself, never to the name, so a second
// DNS answer cannot move the connection (DNS rebinding). `servername` is what
// SNI and certificate verification use. node:https rather than fetch because it
// does not follow redirects, does not decompress, and does not read HTTPS_PROXY.
//
// Used only for OAuth client metadata documents (src/client-metadata.ts), the
// one place this server requests a URL an anonymous caller chose.
import { Resolver } from "node:dns/promises";
import type { ClientRequest, IncomingMessage } from "node:http";
import { request as httpsRequest, type RequestOptions } from "node:https";
import { BlockList, isIP } from "node:net";

export const FETCH_TIMEOUT_MS = 5_000;
// The CIMD draft recommends reading at most 5 KB. Every published document we
// know is under 1 KB; twice the recommendation leaves room for one that grows,
// since a refused document means nobody can sign in with that app.
export const MAX_BODY_BYTES = 10 * 1024;
// Interim (1xx) responses allowed before the real one. Each is small and none
// counts against the body cap, so a server could otherwise stream them freely
// until the deadline.
const MAX_INTERIM_RESPONSES = 5;
export const MAX_URL_LENGTH = 2_000;

// IANA IPv4 special-purpose registry entries that are not globally reachable,
// plus multicast and the deprecated 6to4 relay range.
const NON_PUBLIC_V4 = new BlockList();
for (const [net, prefix] of [
    ["0.0.0.0", 8], // "this network", unspecified
    ["10.0.0.0", 8], // private
    ["100.64.0.0", 10], // CGNAT
    ["127.0.0.0", 8], // loopback
    ["169.254.0.0", 16], // link-local, cloud metadata
    ["172.16.0.0", 12], // private
    ["192.0.0.0", 24], // IETF protocol assignments
    ["192.0.2.0", 24], // documentation
    ["192.88.99.0", 24], // 6to4 relay anycast
    ["192.168.0.0", 16], // private
    ["198.18.0.0", 15], // benchmarking
    ["198.51.100.0", 24], // documentation
    ["203.0.113.0", 24], // documentation
    ["224.0.0.0", 4], // multicast
    ["240.0.0.0", 4], // reserved, broadcast
] as const)
    NON_PUBLIC_V4.addSubnet(net, prefix, "ipv4");

// IPv6 is an allowlist: only 2000::/3 is allocated as global unicast. That
// alone refuses ::, ::1, IPv4-mapped and -compatible, NAT64, discard-only,
// SRv6, unique-local, link-local, site-local and multicast.
const GLOBAL_V6 = new BlockList();
GLOBAL_V6.addSubnet("2000::", 3, "ipv6");
// The parts of 2000::/3 that are special-purpose or wrap an IPv4 address.
const NON_PUBLIC_V6 = new BlockList();
for (const [net, prefix] of [
    ["2001::", 23], // IETF assignments: Teredo, benchmarking, ORCHID
    ["2001:db8::", 32], // documentation
    ["2002::", 16], // 6to4
    ["3fff::", 20], // documentation
] as const)
    NON_PUBLIC_V6.addSubnet(net, prefix, "ipv6");

// BlockList.check answers false for anything it cannot parse and for the wrong
// family, so the family comes from isIP and anything else is refused here. The
// two families stay in separate lists: an IPv4-mapped rule also matches IPv4.
export function isPublicAddress(address: string): boolean {
    switch (isIP(address)) {
        case 4:
            return !NON_PUBLIC_V4.check(address, "ipv4");
        case 6:
            return (
                !address.includes("%") &&
                GLOBAL_V6.check(address, "ipv6") &&
                !NON_PUBLIC_V6.check(address, "ipv6")
            );
        default:
            return false;
    }
}

export type FetchFailure =
    | "dns_failed"
    | "address_not_public"
    | "connect_failed"
    | "timeout"
    | "bad_status"
    | "bad_content_type"
    | "bad_encoding"
    | "too_large"
    | "truncated"
    | "bad_json";

// `reason` is a fixed word, safe to log. Never the URL or the remote's text.
export class SafeFetchError extends Error {
    constructor(readonly reason: FetchFailure) {
        super(`metadata fetch failed: ${reason}`);
        this.name = "SafeFetchError";
    }
}

// A dotted DNS name whose last label is not numeric.
const DNS_NAME =
    /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?!\d+$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

// A "%" that is not an escape. URL keeps it as written, so the href check
// below does not catch it.
const BAD_PERCENT = /%(?![0-9A-Fa-f]{2})/;

// A URL this module will fetch, or null. A query is refused: with one, a URL
// could name this server's own /authorize with another URL nested inside it,
// each request starting the next. No known client uses one. Requiring the string to equal its own
// serialization refuses dot segments (also %2e), an explicit :443, upper-case
// or percent-encoded hosts, numeric IPv4 forms, backslashes, whitespace and an
// empty userinfo in one rule.
export function parseFetchableUrl(raw: string): URL | null {
    if (raw.length > MAX_URL_LENGTH || !raw.startsWith("https://")) return null;
    if (/[#?]/.test(raw) || BAD_PERCENT.test(raw)) return null;
    if (!URL.canParse(raw)) return null;
    const url = new URL(raw);
    const plain =
        url.href === raw &&
        url.username === "" &&
        url.password === "" &&
        url.port === "" &&
        url.pathname !== "/";
    return plain && DNS_NAME.test(url.hostname) ? url : null;
}

export type ResolvedAddress = { address: string; family: number };

// What a test replaces: DNS and the transport. No mock.module needed.
export interface FetchDeps {
    // `signal` aborts at the deadline; the lookup should stop then.
    resolve: (host: string, signal: AbortSignal) => Promise<ResolvedAddress[]>;
    request: (
        options: RequestOptions,
        onResponse: (res: IncomingMessage) => void,
    ) => ClientRequest;
    timeoutMs: number;
}

// Asks DNS directly rather than through lookup(): that one runs getaddrinfo on
// a small thread pool and cannot be cancelled, so names whose servers never
// answer would pile up there after their fetch had timed out and hold up
// everyone else's. One family failing is fine as long as the other answers.
export async function resolveHost(
    host: string,
    signal: AbortSignal,
    resolver: Resolver = new Resolver(),
): Promise<ResolvedAddress[]> {
    if (signal.aborted) return [];
    const cancel = () => resolver.cancel();
    signal.addEventListener("abort", cancel, { once: true });
    try {
        const [v4, v6] = await Promise.allSettled([
            resolver.resolve4(host),
            resolver.resolve6(host),
        ]);
        const found = (
            r: PromiseSettledResult<string[]>,
            family: number,
        ): ResolvedAddress[] =>
            r.status === "fulfilled"
                ? r.value.map((address) => ({ address, family }))
                : [];
        return [...found(v4, 4), ...found(v6, 6)];
    } finally {
        signal.removeEventListener("abort", cancel);
    }
}

const DEFAULT_DEPS: FetchDeps = {
    resolve: resolveHost,
    request: httpsRequest,
    timeoutMs: FETCH_TIMEOUT_MS,
};

export interface FetchedJson {
    json: unknown;
    cacheControl: string | undefined;
}

// Every address has to be public, not just the one used: a name that mixes
// public and private answers is a rebinding attempt or a misconfiguration.
// IPv4 is preferred because a container often has no IPv6 route.
async function resolvePublic(
    host: string,
    resolve: FetchDeps["resolve"],
    signal: AbortSignal,
): Promise<string> {
    const found = await resolve(host, signal).catch(() => []);
    if (found.length === 0) throw new SafeFetchError("dns_failed");
    if (!found.every((a) => isPublicAddress(a.address))) {
        throw new SafeFetchError("address_not_public");
    }
    const v4 = found.find((a) => isIP(a.address) === 4);
    return (v4 ?? found[0]!).address;
}

function requestOptions(
    url: URL,
    address: string,
    signal: AbortSignal,
): RequestOptions {
    return {
        host: address,
        port: 443,
        servername: url.hostname,
        path: url.pathname,
        method: "GET",
        // No pool: a kept-alive socket was verified for some other request.
        agent: false,
        // Explicit, so NODE_TLS_REJECT_UNAUTHORIZED=0 cannot switch it off.
        rejectUnauthorized: true,
        signal,
        headers: {
            host: url.hostname,
            accept: "application/json",
            "accept-encoding": "identity",
            "user-agent": "oauth-client-metadata-fetcher",
        },
    };
}

const JSON_TYPE = /^application\/(?:json|[a-z0-9!#$&^_.+-]+\+json)\s*(?:;|$)/i;

// What the headers alone already rule out. Redirects fall under bad_status.
function headerFailure(res: IncomingMessage): FetchFailure | null {
    if (res.statusCode !== 200) return "bad_status";
    if (!JSON_TYPE.test(res.headers["content-type"] ?? "")) {
        return "bad_content_type";
    }
    // Asked for identity. Refusing the rest means nothing is ever inflated.
    const encoding = res.headers["content-encoding"] ?? "identity";
    if (encoding.toLowerCase() !== "identity") return "bad_encoding";
    if (Number(res.headers["content-length"] ?? 0) > MAX_BODY_BYTES) {
        return "too_large";
    }
    return null;
}

// The body, or a rejection as soon as one byte too many arrives.
function readCapped(res: IncomingMessage): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
                reject(new SafeFetchError("too_large"));
                res.destroy();
                return;
            }
            chunks.push(chunk);
        });
        res.on("end", () => resolve(Buffer.concat(chunks)));
        res.on("error", () => reject(new SafeFetchError("truncated")));
        // After "end" this is a no-op; before it, the peer hung up early.
        res.on("close", () => reject(new SafeFetchError("truncated")));
    });
}

function openResponse(
    options: RequestOptions,
    request: FetchDeps["request"],
): Promise<IncomingMessage> {
    return new Promise((resolve, reject) => {
        const fail = () => reject(new SafeFetchError("connect_failed"));
        const req = request(options, resolve);
        // Stays attached for the request's whole life: an abort after the
        // response has started also emits "error" here.
        req.on("error", fail);
        // A 101 or a close without a response ends here instead of hanging.
        req.on("close", fail);
        let interim = 0;
        req.on("information", () => {
            if (++interim > MAX_INTERIM_RESPONSES) {
                fail();
                req.destroy();
            }
        });
        req.end();
    });
}

function parseJson(body: Buffer): unknown {
    try {
        return JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(body),
        );
    } catch {
        throw new SafeFetchError("bad_json");
    }
}

// Fetch `url` (from parseFetchableUrl). Throws only SafeFetchError.
export async function fetchPublicJson(
    url: URL,
    overrides: Partial<FetchDeps> = {},
): Promise<FetchedJson> {
    const deps = { ...DEFAULT_DEPS, ...overrides };
    const abort = new AbortController();
    const work = async (): Promise<FetchedJson> => {
        const address = await resolvePublic(
            url.hostname,
            deps.resolve,
            abort.signal,
        );
        // An answer that arrived too late: do not connect for a caller
        // already gone.
        if (abort.signal.aborted) throw new SafeFetchError("timeout");
        const res = await openResponse(
            requestOptions(url, address, abort.signal),
            deps.request,
        );
        const failure = headerFailure(res);
        if (failure) throw new SafeFetchError(failure);
        const json = parseJson(await readCapped(res));
        return { json, cacheControl: res.headers["cache-control"] };
    };
    // One deadline over DNS, connect, TLS, headers and body.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(
            () => reject(new SafeFetchError("timeout")),
            deps.timeoutMs,
        );
    });
    try {
        return await Promise.race([work(), deadline]);
    } finally {
        clearTimeout(timer);
        // Closes the socket on every path, including refusals that never read
        // the body.
        abort.abort();
    }
}
