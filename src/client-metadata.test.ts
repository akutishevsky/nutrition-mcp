import { describe, expect, test } from "bun:test";
import {
    CACHE_CEILING_MS,
    CACHE_DEFAULT_MS,
    CACHE_FLOOR_MS,
    CACHE_MAX_ENTRIES,
    MAX_FETCHES,
    MAX_FETCHES_PER_IP,
    STALE_MS,
    cacheLifetime,
    createClientMetadataResolver,
    validateClientMetadata,
    type ClientMetadataResult,
} from "./client-metadata.js";
import {
    SafeFetchError,
    type FetchFailure,
    type FetchedJson,
} from "./public-fetch.js";

const ID = "https://app.example/oauth/client.json";
const REDIRECT = "https://app.example/callback";

function doc(over: Record<string, unknown> = {}) {
    return {
        client_id: ID,
        client_name: "App",
        redirect_uris: [REDIRECT],
        ...over,
    };
}

describe("validateClientMetadata", () => {
    // As served on 2027-01-02, trimmed to the fields that are read. Each has
    // something a stricter reading of the rules would have refused.
    test("accepts the documents real clients publish", () => {
        const published = [
            {
                client_id: "https://claude.ai/oauth/mcp-oauth-client-metadata",
                client_name: "Claude",
                redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
                grant_types: [
                    "authorization_code",
                    "refresh_token",
                    "urn:ietf:params:oauth:grant-type:jwt-bearer",
                ],
                response_types: ["code"],
                token_endpoint_auth_method: "none",
            },
            {
                client_id:
                    "https://claude.ai/oauth/claude-code-client-metadata",
                client_name: "Claude Code",
                redirect_uris: [
                    "http://localhost/callback",
                    "http://127.0.0.1/callback",
                ],
                token_endpoint_auth_method: "none",
            },
            {
                client_id: "https://chatgpt.com/oauth/client.json",
                client_name: "ChatGPT",
                redirect_uris: [
                    "https://chatgpt.com/connector_platform_oauth_redirect",
                ],
                token_endpoint_auth_method: "private_key_jwt",
                token_endpoint_auth_methods_supported: [
                    "none",
                    "private_key_jwt",
                ],
            },
            {
                client_id: "https://vscode.dev/oauth/client-metadata.json",
                client_name: "Visual Studio Code",
                redirect_uris: [
                    "http://127.0.0.1:33418/",
                    "https://vscode.dev/redirect",
                ],
                grant_types: [
                    "authorization_code",
                    "refresh_token",
                    "urn:ietf:params:oauth:grant-type:device_code",
                ],
                token_endpoint_auth_method: "none",
            },
        ];
        for (const json of published)
            expect(validateClientMetadata(json, json.client_id)).toEqual({
                ok: true,
                redirectUris: json.redirect_uris,
            });
    });

    test("names what is wrong with an unusable document", () => {
        const cases: [unknown, string][] = [
            [null, "not_an_object"],
            [[doc()], "not_an_object"],
            [doc({ client_id: `${ID}/` }), "client_id_mismatch"],
            [doc({ client_id: undefined }), "client_id_mismatch"],
            [doc({ client_name: undefined }), "missing_client_name"],
            [doc({ client_name: "" }), "missing_client_name"],
            [doc({ client_secret: "s" }), "has_client_secret"],
            [
                doc({ token_endpoint_auth_method: "private_key_jwt" }),
                "no_public_auth_method",
            ],
            [
                doc({
                    token_endpoint_auth_method: "none",
                    token_endpoint_auth_methods_supported: ["private_key_jwt"],
                }),
                "no_public_auth_method",
            ],
            [
                doc({ grant_types: ["refresh_token"] }),
                "no_authorization_code_grant",
            ],
            [doc({ response_types: ["token"] }), "no_code_response_type"],
            [doc({ redirect_uris: undefined }), "no_usable_redirect_uri"],
            [doc({ redirect_uris: REDIRECT }), "no_usable_redirect_uri"],
            [
                doc({ redirect_uris: ["http://evil.example/cb", 7] }),
                "no_usable_redirect_uri",
            ],
        ];
        for (const [json, reason] of cases)
            expect(validateClientMetadata(json, ID)).toEqual({
                ok: false,
                reason: reason as never,
            });
    });

    test("a redirect that breaks our rules is dropped, not fatal", () => {
        expect(
            validateClientMetadata(
                doc({ redirect_uris: ["javascript:alert(1)", REDIRECT] }),
                ID,
            ),
        ).toEqual({ ok: true, redirectUris: [REDIRECT] });
    });
});

test("cacheLifetime keeps a floor and a ceiling", () => {
    const fresh = (h?: string) => cacheLifetime(h).freshMs;
    const stale = (h?: string) => cacheLifetime(h).staleMs;
    expect(fresh()).toBe(CACHE_DEFAULT_MS);
    expect(fresh("public, max-age=300")).toBe(300_000);
    expect(fresh("public, max-age=0, s-maxage=3600")).toBe(CACHE_FLOOR_MS);
    expect(fresh("max-age=99999999")).toBe(CACHE_CEILING_MS);
    expect(fresh("max-age=abc")).toBe(CACHE_DEFAULT_MS);
    expect(fresh("no-store,no-cache,max-age=0")).toBe(CACHE_FLOOR_MS);
    expect(stale("max-age=300")).toBe(STALE_MS);
    expect(stale("no-store,no-cache,max-age=0")).toBe(0);
    expect(stale("max-age=300, must-revalidate")).toBe(0);
});

describe("createClientMetadataResolver", () => {
    function setup(cacheControl = "max-age=300") {
        const state = {
            clock: 1_000_000,
            fetched: [] as string[],
            answer: async (url: URL): Promise<FetchedJson> => ({
                json: doc({ client_id: url.href }),
                cacheControl,
            }),
        };
        const resolve = createClientMetadataResolver({
            now: () => state.clock,
            fetchJson: (url) => {
                state.fetched.push(url.href);
                return state.answer(url);
            },
        });
        return { state, resolve };
    }
    const fails = (reason: FetchFailure) => async () => {
        throw new SafeFetchError(reason);
    };
    const GOOD: ClientMetadataResult = { ok: true, redirectUris: [REDIRECT] };

    test("fetches once while fresh, again after", async () => {
        const { state, resolve } = setup();
        expect(await resolve(ID, "ip")).toEqual(GOOD);
        state.clock += 299_000;
        await resolve(ID, "ip");
        expect(state.fetched).toHaveLength(1);
        state.clock += 2_000;
        await resolve(ID, "ip");
        expect(state.fetched).toHaveLength(2);
    });

    test("callers asking together share one fetch", async () => {
        const { state, resolve } = setup();
        const all = await Promise.all(
            Array.from({ length: 30 }, (_, i) => resolve(ID, `ip-${i}`)),
        );
        expect(all.every((r) => r.ok)).toBe(true);
        expect(state.fetched).toHaveLength(1);
    });

    test("a failure is not cached", async () => {
        const { state, resolve } = setup();
        const good = state.answer;
        state.answer = fails("timeout");
        expect(await resolve(ID, "ip")).toEqual({
            ok: false,
            temporary: true,
            reason: "timeout",
        });
        state.answer = good;
        expect(await resolve(ID, "ip")).toEqual(GOOD);
    });

    test("an outage falls back to the last good copy, for a limited time", async () => {
        const { state, resolve } = setup();
        await resolve(ID, "ip");
        state.answer = fails("timeout");
        state.clock += 301_000;
        expect(await resolve(ID, "ip")).toEqual(GOOD);
        state.clock += STALE_MS;
        expect((await resolve(ID, "ip")).ok).toBe(false);
    });

    test("an error status keeps the good copy, a broken document drops it", async () => {
        for (const [reason, keeps] of [
            ["bad_status", true],
            ["bad_content_type", false],
            ["bad_encoding", false],
            ["too_large", false],
            ["bad_json", false],
        ] as const) {
            const { state, resolve } = setup();
            await resolve(ID, "ip");
            state.clock += 301_000;
            state.answer = fails(reason);
            expect(await resolve(ID, "ip")).toEqual(
                keeps ? GOOD : { ok: false, temporary: false, reason },
            );
            state.answer = fails("timeout");
            expect([reason, (await resolve(ID, "ip")).ok]).toEqual([
                reason,
                keeps,
            ]);
        }
    });

    test("no-store forbids that fallback", async () => {
        const { state, resolve } = setup("no-store");
        await resolve(ID, "ip");
        state.answer = fails("timeout");
        state.clock += CACHE_FLOOR_MS + 1;
        expect((await resolve(ID, "ip")).ok).toBe(false);
    });

    test("a document that turned unusable drops the good copy", async () => {
        const { state, resolve } = setup();
        await resolve(ID, "ip");
        state.clock += 301_000;
        state.answer = async () => ({
            json: doc({ client_id: "https://other.example/x" }),
            cacheControl: undefined,
        });
        expect(await resolve(ID, "ip")).toEqual({
            ok: false,
            temporary: false,
            reason: "client_id_mismatch",
        });
        state.answer = fails("timeout");
        expect((await resolve(ID, "ip")).ok).toBe(false);
    });

    test("one IP cannot hold every fetch slot, and slots are given back", async () => {
        const { state, resolve } = setup();
        const good = state.answer;
        const release: (() => void)[] = [];
        state.answer = (url) =>
            new Promise((done) => release.push(() => done(good(url))));
        const slow = Array.from({ length: MAX_FETCHES_PER_IP }, (_, i) =>
            resolve(`https://slow.example/${i}`, "greedy"),
        );
        const busy = { ok: false, temporary: true, reason: "busy" } as const;
        expect(await resolve(ID, "greedy")).toEqual(busy);
        const others = Array.from(
            { length: MAX_FETCHES - MAX_FETCHES_PER_IP },
            (_, i) => resolve(`https://slow.example/o${i}`, `ip-${i}`),
        );
        expect(await resolve(ID, "someone-else")).toEqual(busy);
        for (const go of release) go();
        await Promise.all([...slow, ...others]);
        state.answer = good;
        expect(await resolve(ID, "greedy")).toEqual(GOOD);
    });

    test("the cache is bounded and drops the least recently used", async () => {
        const { state, resolve } = setup();
        await resolve(ID, "ip");
        await resolve("https://app.example/second", "ip");
        for (let i = 0; i < CACHE_MAX_ENTRIES - 1; i++) {
            await resolve(ID, "ip");
            await resolve(`https://app.example/n${i}`, "ip");
        }
        const before = state.fetched.length;
        await resolve(ID, "ip");
        expect(state.fetched).toHaveLength(before);
        await resolve("https://app.example/second", "ip");
        expect(state.fetched).toHaveLength(before + 1);
    });
});
