import {
    test,
    expect,
    describe,
    beforeEach,
    afterEach,
    spyOn,
    type Mock,
} from "bun:test";
import {
    PARTNER_BODY_MAX_BYTES,
    createPartnerRouter,
    type PartnerApiDeps,
    type PartnerStore,
} from "./partner-api.js";
import {
    DASHBOARD_SESSION_PREFIX,
    DashboardSessionCache,
    dashboardCsrf,
    dashboardSession,
} from "./dashboard-auth.js";
import type { DashboardSessionStore } from "./dashboard-session-store.js";
import { PARTNER_WRITE_LIMIT_PER_WINDOW, _resetBuckets } from "./rate-limit.js";
import { AlreadyPairedError } from "./supabase.js";
import { newOpaqueToken } from "./token-hash.js";

// The router behind the real dashboardSession over an in-memory session store,
// so the cookie and its csrf are the real ones. No mock.module and no database:
// the partner store is a dep, and every call a test did not expect throws.

const USER = "11111111-1111-4111-8111-111111111111";
const PARTNER = "22222222-2222-4222-8222-222222222222";
const SESSION = DASHBOARD_SESSION_PREFIX + "a".repeat(43);
const ORIGIN = "https://nm.test";
const HTTPS = { host: "nm.test", "x-forwarded-proto": "https" };
const TOKEN = newOpaqueToken();
const SINCE = "2026-12-19T10:00:00.123456+00:00";
const EXPIRES = "2026-12-20T10:00:00.000Z";
const BASE = "/api/dashboard/partner";

const POSTS = [
    "invite",
    "invite/cancel",
    "preview",
    "accept",
    "rename",
    "seen",
    "disconnect",
] as const;
/** A body each POST accepts, csrf aside. */
const GOOD: Record<(typeof POSTS)[number], Record<string, unknown>> = {
    invite: { name: "Anna" },
    "invite/cancel": {},
    preview: { token: TOKEN },
    accept: { token: TOKEN, name: "Bo" },
    rename: { name: "Love", since: SINCE },
    seen: {},
    disconnect: { since: SINCE },
};

const PAIRED = {
    partnerId: PARTNER,
    name: "Anna",
    since: SINCE,
    seen: true,
};

let log: Mock<typeof console.log>;
let warn: Mock<typeof console.warn>;
beforeEach(() => {
    _resetBuckets();
    log = spyOn(console, "log").mockImplementation(() => {});
    warn = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
    log.mockRestore();
    warn.mockRestore();
});
const lines = () =>
    [...log.mock.calls, ...warn.mock.calls].map((a) => a.join(" "));

function build(
    store: Partial<PartnerStore> = {},
    deps: Partial<PartnerApiDeps> = {},
    sessionStatus: "valid" | "invalid" | "unavailable" = "valid",
) {
    // The default limiters are process-wide; each app starts with them empty.
    _resetBuckets();
    const calls: unknown[][] = [];
    const counts = { lookups: 0 };
    const record =
        <T>(name: string, value: T) =>
        async (...args: unknown[]) => {
            calls.push([name, ...args]);
            return value;
        };
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const sessions: DashboardSessionStore = {
        async create() {},
        async touch() {},
        async delete() {},
        async lookup(token) {
            counts.lookups++;
            if (sessionStatus !== "valid") return { status: sessionStatus };
            if (token !== SESSION) return { status: "invalid" };
            return {
                status: "valid",
                session: {
                    id: "s-1",
                    user_id: USER,
                    created_at: new Date().toISOString(),
                    last_seen_at: new Date().toISOString(),
                    expires_at: future,
                    absolute_expires_at: future,
                },
            };
        },
    };
    const app = createPartnerRouter({
        session: dashboardSession({
            store: sessions,
            sessionCache: new DashboardSessionCache(),
        }),
        store: {
            getPartner: record("getPartner", null),
            getPartnerInvite: record("getPartnerInvite", null),
            createPartnerInvite: record("createPartnerInvite", {
                token: TOKEN,
                expiresAt: EXPIRES,
            }),
            cancelPartnerInvite: record("cancelPartnerInvite", undefined),
            previewPartnerInvite: record("previewPartnerInvite", {
                status: "ok" as const,
                inviterName: "Anna",
                expiresAt: EXPIRES,
            }),
            acceptPartnerInvite: record("acceptPartnerInvite", "ok" as const),
            renamePartner: record("renamePartner", "ok" as const),
            markPartnerSeen: record("markPartnerSeen", undefined),
            disconnectPartner: record("disconnectPartner", "ok" as const),
            ...store,
        },
        ...deps,
    });
    const cookie = `__Host-nm_dash=${SESSION}`;
    const get = (headers: Record<string, string> = { cookie }) =>
        app.request(BASE, { headers: { ...HTTPS, ...headers } });
    const post = (
        path: string,
        body: unknown,
        headers: Record<string, string | undefined> = {},
    ) => {
        const all = {
            ...HTTPS,
            cookie,
            origin: ORIGIN,
            "content-type": "application/json",
            ...headers,
        };
        return app.request(`${BASE}/${path}`, {
            method: "POST",
            headers: Object.fromEntries(
                Object.entries(all).filter(([, v]) => v !== undefined),
            ) as Record<string, string>,
            body: typeof body === "string" ? body : JSON.stringify(body),
        });
    };
    const csrf = dashboardCsrf(SESSION);
    const send = (path: string, body: Record<string, unknown>) =>
        post(path, { ...body, csrf });
    return { app, get, post, send, csrf, calls, counts };
}

async function refusal(res: Response) {
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.ok).toBe(false);
    expect(typeof body.message).toBe("string");
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    return { status: res.status, error: body.error };
}

describe("GET /api/dashboard/partner", () => {
    test("nobody: both null", async () => {
        const { get } = build();
        const res = await get();
        expect(res.status).toBe(200);
        expect(res.headers.get("Cache-Control")).toBe("private, no-store");
        expect(await res.json()).toEqual({
            ok: true,
            partner: null,
            invite: null,
        });
    });

    test("paired: name, since and isNew, never the partner's id or a leftover invite", async () => {
        for (const seen of [false, true]) {
            const { get } = build({
                getPartner: async () => ({
                    partnerId: PARTNER,
                    name: "Anna",
                    since: "2026-12-19T10:00:00Z",
                    seen,
                }),
                getPartnerInvite: async () => ({ expiresAt: EXPIRES }),
            });
            expect(await (await get()).json()).toEqual({
                ok: true,
                partner: {
                    name: "Anna",
                    since: "2026-12-19T10:00:00Z",
                    isNew: !seen,
                },
                invite: null,
            });
        }
    });

    test("a live invite shows its expiry only", async () => {
        const { get } = build({
            getPartnerInvite: async () => ({ expiresAt: EXPIRES }),
        });
        expect(await (await get()).json()).toEqual({
            ok: true,
            partner: null,
            invite: { expiresAt: EXPIRES },
        });
    });

    test("signed out, and a session outage", async () => {
        const out = build();
        expect(await refusal(await out.get({}))).toEqual({
            status: 401,
            error: "unauthenticated",
        });
        const down = build({}, {}, "unavailable");
        expect(await refusal(await down.get())).toEqual({
            status: 503,
            error: "unavailable",
        });
        expect([...out.calls, ...down.calls]).toEqual([]);
        expect(lines()).toEqual([
            "[dashboard] route=partner result=unauthenticated",
            "[dashboard] route=partner result=unavailable",
        ]);
    });
});

describe("what every POST requires", () => {
    test("succeeds same-origin with the csrf (baseline for the refusals)", async () => {
        for (const path of POSTS) {
            const { send } = build({ getPartner: async () => PAIRED });
            const res = await send(path, GOOD[path]);
            expect({ path, status: res.status }).toEqual({ path, status: 200 });
            expect(res.headers.get("Cache-Control")).toBe("private, no-store");
        }
        expect(lines()).toEqual(
            POSTS.map(
                (p) =>
                    `[dashboard] route=partner-${p.replace("/", "-")} result=ok`,
            ),
        );
    });

    test("refuses another origin, even with the right csrf, before any lookup", async () => {
        for (const path of POSTS) {
            for (const headers of [
                { origin: "https://evil.test" },
                { origin: "http://nm.test" },
                { origin: undefined },
                { origin: "null" },
                { origin: "null", "sec-fetch-site": "cross-site" },
                { origin: undefined, "sec-fetch-site": "same-origin" },
            ]) {
                const { post, csrf, calls, counts } = build();
                const res = await post(path, { ...GOOD[path], csrf }, headers);
                expect({ path, headers, ...(await refusal(res)) }).toEqual({
                    path,
                    headers,
                    status: 403,
                    error: "forbidden",
                });
                expect(calls).toEqual([]);
                expect(counts.lookups).toBe(0);
            }
        }
    });

    test("accepts Origin null from a same-origin fetch, as sign-out does", async () => {
        const { post, csrf } = build();
        const res = await post(
            "seen",
            { csrf },
            { origin: "null", "sec-fetch-site": "same-origin" },
        );
        expect(res.status).toBe(200);
    });

    test("refuses a missing, wrong or non-string csrf", async () => {
        for (const path of POSTS) {
            for (const csrf of [
                undefined,
                "",
                "x",
                dashboardCsrf(DASHBOARD_SESSION_PREFIX + "b".repeat(43)),
                SESSION,
                1,
                [dashboardCsrf(SESSION)],
            ]) {
                const { post, calls } = build();
                const res = await post(path, { ...GOOD[path], csrf });
                expect({ path, csrf, ...(await refusal(res)) }).toEqual({
                    path,
                    csrf,
                    status: 403,
                    error: "forbidden",
                });
                expect(calls).toEqual([]);
            }
        }
    });

    test("refuses a signed-out caller, and an outage is not a sign-out", async () => {
        for (const path of POSTS) {
            const { post, csrf, calls } = build();
            const body = { ...GOOD[path], csrf };
            expect(
                await refusal(await post(path, body, { cookie: undefined })),
            ).toEqual({ status: 401, error: "unauthenticated" });
            expect(calls).toEqual([]);
            const dead = build({}, {}, "invalid");
            expect(await refusal(await dead.post(path, body))).toEqual({
                status: 401,
                error: "unauthenticated",
            });
            const down = build({}, {}, "unavailable");
            expect(await refusal(await down.post(path, body))).toEqual({
                status: 503,
                error: "unavailable",
            });
        }
    });

    test("refuses a body that is not a JSON object", async () => {
        const { post, csrf, calls } = build();
        for (const body of ["", "{", "[]", "null", '"x"'])
            expect(await refusal(await post("seen", body))).toEqual({
                status: 400,
                error: "bad_request",
            });
        for (const type of ["text/plain", "application/x-www-form-urlencoded"])
            expect(
                await refusal(
                    await post("seen", { csrf }, { "content-type": type }),
                ),
            ).toEqual({ status: 400, error: "bad_request" });
        expect(calls).toEqual([]);
    });

    test("refuses a large body in the envelope, with or without a length", async () => {
        const { post, csrf, calls } = build();
        const body = JSON.stringify({
            csrf,
            name: "x".repeat(PARTNER_BODY_MAX_BYTES),
        });
        for (const headers of [{}, { "content-length": String(body.length) }]) {
            const res = await post("rename", body, headers);
            expect(await refusal(res)).toEqual({
                status: 413,
                error: "bad_request",
            });
        }
        expect(calls).toEqual([]);
    });

    test("GET on a write route does nothing", async () => {
        const { app, calls } = build();
        for (const path of POSTS) {
            const res = await app.request(`${BASE}/${path}`, {
                headers: { ...HTTPS, cookie: `__Host-nm_dash=${SESSION}` },
            });
            expect(res.status).toBe(404);
        }
        expect(calls).toEqual([]);
    });
});

describe("rate limits", () => {
    const refused = () => ({
        allowed: false,
        retryAfterSeconds: 7,
        remaining: 0,
        limit: 1,
    });

    test("the dashboard bucket covers the read and the writes", async () => {
        const { get, send, calls } = build({}, { rateLimit: refused });
        for (const res of [await get(), await send("seen", {})]) {
            expect(res.headers.get("Retry-After")).toBe("7");
            expect(await refusal(res)).toEqual({
                status: 429,
                error: "rate_limited",
            });
        }
        expect(calls).toEqual([]);
    });

    test("writes have their own bucket, shared by every POST; reads do not", async () => {
        const { get, send } = build();
        for (let i = 0; i < PARTNER_WRITE_LIMIT_PER_WINDOW; i++)
            expect(
                (await send(i % 2 ? "seen" : "preview", GOOD.preview)).ok,
            ).toBe(true);
        expect(await refusal(await send("accept", GOOD.accept))).toEqual({
            status: 429,
            error: "rate_limited",
        });
        expect((await get()).status).toBe(200);
    });
});

describe("invite", () => {
    test("returns the token and its expiry for a cleaned name", async () => {
        const { send, calls } = build();
        const res = await send("invite", { name: "  An\u202ena \n K " });
        expect(await res.json()).toEqual({
            ok: true,
            token: TOKEN,
            expiresAt: EXPIRES,
        });
        expect(calls).toEqual([["createPartnerInvite", USER, "Anna K"]]);
    });

    test("409 when already paired", async () => {
        const { send } = build({
            createPartnerInvite: async () => {
                throw new AlreadyPairedError();
            },
        });
        expect(await refusal(await send("invite", GOOD.invite))).toEqual({
            status: 409,
            error: "already_paired",
        });
    });

    test("cancel removes the caller's own invite", async () => {
        const { send, calls } = build();
        expect(await (await send("invite/cancel", {})).json()).toEqual({
            ok: true,
        });
        expect(calls).toEqual([["cancelPartnerInvite", USER]]);
    });
});

test("a name that cleans to nothing, is too long or is no string is 400 invalid_name", async () => {
    const { send, calls } = build();
    for (const path of ["invite", "accept", "rename"] as const)
        for (const name of [undefined, null, 5, "", " \u200b ", "x".repeat(41)])
            expect({
                path,
                name,
                ...(await refusal(await send(path, { ...GOOD[path], name }))),
            }).toEqual({ path, name, status: 400, error: "invalid_name" });
    expect(calls).toEqual([]);
});

describe("preview and accept", () => {
    test("preview names the inviter", async () => {
        const { send, calls } = build();
        const res = await send("preview", { token: TOKEN });
        expect(await res.json()).toEqual({
            ok: true,
            inviterName: "Anna",
            expiresAt: EXPIRES,
        });
        expect(calls).toEqual([["previewPartnerInvite", TOKEN, USER]]);
    });

    test("accept passes the caller's own name", async () => {
        const { send, calls } = build();
        const res = await send("accept", { token: TOKEN, name: " Bo " });
        expect(await res.json()).toEqual({ ok: true });
        expect(calls).toEqual([["acceptPartnerInvite", TOKEN, USER, "Bo"]]);
    });

    test("every refusal has its status and code", async () => {
        for (const [status, want] of [
            ["invalid", { status: 404, error: "invalid_invite" }],
            ["own", { status: 409, error: "own_invite" }],
            ["already_paired", { status: 409, error: "already_paired" }],
        ] as const) {
            const { send } = build({
                previewPartnerInvite: async () => ({ status }),
                acceptPartnerInvite: async () => status,
            });
            expect(await refusal(await send("preview", GOOD.preview))).toEqual(
                want,
            );
            expect(await refusal(await send("accept", GOOD.accept))).toEqual(
                want,
            );
        }
    });

    test("a token that cannot be one is refused without a read", async () => {
        const { send, calls } = build();
        for (const path of ["preview", "accept"] as const)
            for (const token of [
                undefined,
                1,
                "",
                "x",
                TOKEN + "a",
                `${TOKEN}\n`,
            ])
                expect(
                    await refusal(await send(path, { ...GOOD[path], token })),
                ).toEqual({ status: 404, error: "invalid_invite" });
        expect(calls).toEqual([]);
    });
});

describe("rename, seen, disconnect", () => {
    test("each acts on the caller only", async () => {
        const { send, calls } = build();
        // An id in the body is ignored: the session names the account.
        for (const path of ["rename", "seen", "disconnect"] as const)
            await send(path, { ...GOOD[path], userId: PARTNER });
        expect(calls).toEqual([
            // `since` as sent: the store compares it, at full precision, so
            // the route reads nothing first that could go stale.
            ["renamePartner", USER, "Love", SINCE],
            ["markPartnerSeen", USER],
            ["disconnectPartner", USER, SINCE],
        ]);
    });

    test("renaming without a partner is a 400", async () => {
        const { send } = build({ renamePartner: async () => "none" });
        expect(await refusal(await send("rename", GOOD.rename))).toEqual({
            status: 400,
            error: "bad_request",
        });
    });

    test("a tab showing an earlier pairing changes nothing", async () => {
        const { send, calls } = build({
            // What the page showed is still what a read here would say: only
            // the store, under the pair's lock, knows it has changed.
            getPartner: async () => PAIRED,
            renamePartner: async () => "changed",
            disconnectPartner: async () => "changed",
        });
        for (const path of ["rename", "disconnect"] as const)
            expect(await refusal(await send(path, GOOD[path]))).toEqual({
                status: 409,
                error: "partner_changed",
            });
        expect(calls).toEqual([]);
    });

    test("without a string since neither runs: null would end any pairing", async () => {
        const { send, calls } = build();
        for (const path of ["rename", "disconnect"] as const)
            for (const since of [undefined, null, 1, [SINCE]])
                expect(
                    await refusal(await send(path, { ...GOOD[path], since })),
                ).toEqual({ status: 400, error: "bad_request" });
        expect(calls).toEqual([]);
    });

    test("disconnecting when already disconnected is fine", async () => {
        const { send } = build({ disconnectPartner: async () => "none" });
        expect((await send("disconnect", GOOD.disconnect)).status).toBe(200);
    });
});

describe("failures and the log", () => {
    const failing = (message: string): Partial<PartnerStore> => {
        const boom = async () => {
            throw new Error(message);
        };
        return {
            getPartner: boom,
            createPartnerInvite: boom,
            cancelPartnerInvite: boom,
            previewPartnerInvite: boom,
            acceptPartnerInvite: boom,
            renamePartner: boom,
            markPartnerSeen: boom,
            disconnectPartner: boom,
        };
    };

    test("a store failure is 503 with a ref that joins the one log line", async () => {
        const { get, send } = build(failing("Failed to get partner: timeout"));
        const responses = [await get()];
        for (const path of POSTS) responses.push(await send(path, GOOD[path]));
        for (const [i, res] of responses.entries()) {
            expect(res.status).toBe(503);
            expect(res.headers.get("Retry-After")).toBe("30");
            const body = (await res.json()) as { error: string; ref: string };
            expect(body.error).toBe("unavailable");
            expect(body).not.toHaveProperty("cause");
            expect(JSON.stringify(body)).not.toContain("timeout");
            expect(lines()[i]).toContain(`result=unavailable ref=${body.ref}`);
            expect(lines()[i]).toContain("Failed to get partner: timeout");
        }
        expect(lines()).toHaveLength(responses.length);
    });

    test("a bug is 500 server_error", async () => {
        const { send } = build({
            previewPartnerInvite: (async () => undefined) as never,
        });
        expect(await refusal(await send("preview", GOOD.preview))).toEqual({
            status: 500,
            error: "server_error",
        });
    });

    test("no token, name, id, csrf or cookie reaches a log line, whatever the store says", async () => {
        const names = ["Анна Коваль", "Bo Ek"];
        for (const name of names) {
            const everything = build(
                failing(
                    `Failed to pair: ${TOKEN} ${USER} ${PARTNER} "${name}" ${SESSION}`,
                ),
            );
            for (const app of [build(), everything]) {
                await app.get();
                for (const path of POSTS)
                    await app.send(path, {
                        ...GOOD[path],
                        ...("name" in GOOD[path] ? { name } : {}),
                    });
                await app.post("accept", { ...GOOD.accept, name, csrf: "no" });
            }
        }
        // One per call: (1 read + 7 writes + 1 refusal) × 2 apps × 2 names.
        expect(lines()).toHaveLength(36);
        // The store only repeats a name on the routes that were given one.
        const all = lines().join("\n");
        for (const secret of [
            TOKEN,
            USER,
            PARTNER,
            SESSION,
            dashboardCsrf(SESSION),
        ])
            expect(all).not.toContain(secret);
        const named = lines().filter((l) =>
            /route=partner-(invite|accept|rename) /.test(l),
        );
        expect(named.length).toBeGreaterThan(0);
        for (const name of names) expect(named.join("\n")).not.toContain(name);
    });
});
