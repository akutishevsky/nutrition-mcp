import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createSocket } from "node:dgram";
import { Resolver } from "node:dns/promises";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { gzipSync } from "node:zlib";
import {
    MAX_BODY_BYTES,
    fetchPublicJson,
    isPublicAddress,
    parseFetchableUrl,
    resolveHost,
    type FetchDeps,
    type ResolvedAddress,
} from "./public-fetch.js";

describe("parseFetchableUrl", () => {
    test("accepts the documents real clients publish", () => {
        for (const url of [
            "https://claude.ai/oauth/claude-code-client-metadata",
            "https://claude.ai/oauth/mcp-oauth-client-metadata",
            "https://chatgpt.com/oauth/client.json",
            "https://chatgpt.com/oauth/abc123/client.json",
            "https://antigravity.google/oauth/client-metadata.json",
            "https://vscode.dev/oauth/client-metadata.json",
            "https://cursor.com/oauth/mcp-client.json",
        ])
            expect(parseFetchableUrl(url)?.href).toBe(url);
    });

    test("refuses anything that is not a plain https document URL", () => {
        for (const url of [
            "",
            "0b7f6c0e-8a43-4c7c-9a45-0f2f8f1f7a11",
            "http://a.example/x",
            "HTTPS://a.example/x",
            "https://a.example",
            "https://a.example/",
            "https://a.example:443/x",
            "https://a.example:8443/x",
            "https://a.example/x#",
            "https://a.example/x#f",
            "https://a.example/x?",
            "https://a.example/x?y=1",
            "https://a.example/x%",
            "https://a.example/x%zz",
            "https://u@a.example/x",
            "https://@a.example/x",
            "https://A.example/x",
            "https://%61.example/x",
            "https://a.example/a/../x",
            "https://a.example/a/%2e%2e/x",
            "https://a.example\\x",
            "https:a.example/x",
            "https://a.example/x\n",
            "https://127.0.0.1/x",
            "https://127.1/x",
            "https://2130706433/x",
            "https://[::1]/x",
            "https://[2607:6bc0::10]/x",
            "https://localhost/x",
            "https://a.example./x",
            `https://a.example/${"x".repeat(2000)}`,
        ])
            expect([url, parseFetchableUrl(url)]).toEqual([url, null]);
    });
});

describe("isPublicAddress", () => {
    test("refuses special-use addresses", () => {
        for (const a of [
            "0.0.0.0",
            "10.1.2.3",
            "100.64.0.1",
            "127.0.0.1",
            "169.254.169.254",
            "172.16.0.1",
            "172.31.255.255",
            "192.0.0.1",
            "192.0.2.1",
            "192.168.1.1",
            "198.18.0.1",
            "198.51.100.1",
            "203.0.113.1",
            "224.0.0.1",
            "255.255.255.255",
            "::",
            "::1",
            "::127.0.0.1",
            "::ffff:127.0.0.1",
            "::ffff:8.8.8.8",
            "64:ff9b::7f00:1",
            "2001:0:4136:e378:8000:63bf:3fff:fdd2",
            "2001:db8::1",
            "2002:7f00:1::",
            "fd00:ec2::254",
            "fe80::1",
            "fe80::1%en0",
            "fec0::1",
            "ff02::1",
            "2607:6bc0::10%en0",
            "",
            "localhost",
            "127.1",
        ])
            expect([a, isPublicAddress(a)]).toEqual([a, false]);
    });

    test("accepts public addresses, including just outside a blocked range", () => {
        for (const a of [
            "8.8.8.8",
            "9.255.255.255",
            "11.0.0.0",
            "100.63.255.255",
            "100.128.0.0",
            "172.15.255.255",
            "172.32.0.0",
            "192.167.255.255",
            "223.255.255.255",
            "2607:6bc0::10",
            "2001:4860:4860::8888",
        ])
            expect([a, isPublicAddress(a)]).toEqual([a, true]);
    });
});

// Without this, lookups of names whose servers never answer outlive their fetch.
test("resolveHost cancels its query when the deadline aborts it", async () => {
    let queries = 0;
    const silent = createSocket("udp4");
    silent.on("message", () => queries++);
    await new Promise<void>((done) =>
        silent.bind(0, "127.0.0.1", () => done()),
    );
    try {
        const resolver = new Resolver();
        resolver.setServers([`127.0.0.1:${silent.address().port}`]);
        const abort = new AbortController();
        const pending = resolveHost("slow.test", abort.signal, resolver);
        const deadline = Date.now() + 3000;
        while (queries === 0 && Date.now() < deadline) await Bun.sleep(5);
        expect(queries).toBeGreaterThan(0);
        abort.abort();
        const settled = await Promise.race([
            pending,
            Bun.sleep(1000).then(() => "still waiting"),
        ]);
        expect(settled).toEqual([]);
    } finally {
        silent.close();
    }
});

// Real TLS against a local server. The injected transport records where the
// code meant to connect, then dials the local port instead.
describe("fetchPublicJson", () => {
    const PUBLIC: ResolvedAddress = { address: "93.184.215.14", family: 4 };
    const DOC_URL = parseFetchableUrl("https://good.test/client.json")!;
    const JSON_HEAD = "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n";
    const certs = new Map<string, { key: string; cert: string }>();
    let dir: string;

    beforeAll(() => {
        dir = mkdtempSync(join(tmpdir(), "public-fetch-"));
        for (const host of ["good.test", "other.test"]) {
            const key = join(dir, `${host}.key`);
            const cert = join(dir, `${host}.pem`);
            const made = Bun.spawnSync([
                ..."openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2".split(
                    " ",
                ),
                ...["-keyout", key, "-out", cert, "-subj", `/CN=${host}`],
                ...["-addext", `subjectAltName=DNS:${host}`],
            ]);
            expect(made.exitCode).toBe(0);
            certs.set(host, {
                key: readFileSync(key, "utf8"),
                cert: readFileSync(cert, "utf8"),
            });
        }
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    async function run(
        respond: (socket: tls.TLSSocket) => void,
        opts: Partial<FetchDeps> & { certHost?: string } = {},
    ) {
        const { certHost = "good.test", ...overrides } = opts;
        const pair = certs.get(certHost)!;
        const seen = { head: "", sni: undefined as unknown, closed: false };
        const server = tls.createServer(pair, (socket) => {
            seen.sni = socket.servername;
            socket.on("error", () => {});
            socket.on("close", () => (seen.closed = true));
            socket.once("data", (d) => {
                seen.head = d.toString();
                respond(socket);
            });
        });
        server.on("tlsClientError", () => {});
        await new Promise<void>((done) =>
            server.listen(0, "127.0.0.1", () => done()),
        );
        const { port } = server.address() as AddressInfo;
        const dialed: https.RequestOptions[] = [];
        try {
            const outcome = await fetchPublicJson(DOC_URL, {
                timeoutMs: 1000,
                resolve: async () => [PUBLIC],
                request: (options, onResponse) => {
                    dialed.push(options);
                    return https.request(
                        {
                            ...options,
                            host: "127.0.0.1",
                            port,
                            // Trusted, so only the host name can be wrong.
                            ca: pair.cert,
                        },
                        onResponse,
                    );
                },
                ...overrides,
            }).then(
                (value) => ({ value, reason: undefined }),
                (err) => ({ value: undefined, reason: err.reason ?? err }),
            );
            await Bun.sleep(30);
            return { ...outcome, dialed, seen };
        } finally {
            server.close();
        }
    }

    const send = (body: string | Buffer, head = JSON_HEAD) => {
        const bytes = Buffer.from(body);
        return (s: tls.TLSSocket) =>
            void s.end(
                Buffer.concat([
                    Buffer.from(
                        `${head}content-length: ${bytes.length}\r\n\r\n`,
                    ),
                    bytes,
                ]),
            );
    };
    const repeat = (head: string, chunk: string, everyMs: number) => {
        return (s: tls.TLSSocket) => {
            s.write(head);
            const timer = setInterval(() => s.write(chunk), everyMs);
            s.on("close", () => clearInterval(timer));
        };
    };

    test("connects to the checked address and verifies the host name", async () => {
        const r = await run(
            send('{"a":1}', `${JSON_HEAD}cache-control: max-age=300\r\n`),
        );
        expect(r.value).toEqual({
            json: { a: 1 },
            cacheControl: "max-age=300",
        });
        expect(r.dialed).toHaveLength(1);
        expect(r.dialed[0]).toMatchObject({
            host: PUBLIC.address,
            port: 443,
            servername: "good.test",
            rejectUnauthorized: true,
        });
        expect(r.seen.sni).toBe("good.test");
        expect(r.seen.head).toStartWith("GET /client.json HTTP/1.1\r\n");
        expect(r.seen.head.toLowerCase()).toContain("host: good.test\r\n");
        expect(r.seen.head.toLowerCase()).not.toContain("cookie");
    });

    test("a certificate for another host is refused before anything is sent", async () => {
        const r = await run(send("{}"), { certHost: "other.test" });
        expect(r.reason).toBe("connect_failed");
        expect(r.seen.head).toBe("");
    });

    test("one non-public answer refuses the name without connecting", async () => {
        for (const answers of [
            [{ address: "127.0.0.1", family: 4 }],
            [PUBLIC, { address: "10.0.0.1", family: 4 }],
            [PUBLIC, { address: "::ffff:169.254.169.254", family: 6 }],
        ]) {
            const r = await run(send("{}"), { resolve: async () => answers });
            expect(r.reason).toBe("address_not_public");
            expect(r.dialed).toHaveLength(0);
        }
    });

    test("a name with no answer is a failure of its own", async () => {
        for (const resolve of [
            async () => [],
            async () => {
                throw new Error("ENOTFOUND");
            },
        ]) {
            const r = await run(send("{}"), { resolve });
            expect(r.reason).toBe("dns_failed");
            expect(r.dialed).toHaveLength(0);
        }
    });

    test("IPv4 is used when both are offered", async () => {
        const r = await run(send("{}"), {
            resolve: async () => [
                { address: "2607:6bc0::10", family: 6 },
                PUBLIC,
            ],
        });
        expect(r.dialed[0]!.host).toBe(PUBLIC.address);
    });

    test("the name is resolved once, so a second answer cannot move the connection", async () => {
        let lookups = 0;
        const r = await run(send("{}"), {
            resolve: async () =>
                lookups++ === 0
                    ? [PUBLIC]
                    : [{ address: "127.0.0.1", family: 4 }],
        });
        expect(r.value?.json).toEqual({});
        expect(lookups).toBe(1);
        expect(r.dialed[0]!.host).toBe(PUBLIC.address);
        expect(r.dialed[0]!.lookup).toBeUndefined();
    });

    test("only a 200 counts, and a redirect is not followed", async () => {
        for (const status of [204, 301, 302, 307, 404, 500]) {
            const r = await run(
                send(
                    "",
                    `HTTP/1.1 ${status} X\r\nlocation: https://good.test/x\r\ncontent-type: application/json\r\n`,
                ),
            );
            expect([status, r.reason]).toEqual([status, "bad_status"]);
            expect(r.dialed).toHaveLength(1);
        }
    });

    test("the body is capped, with or without a declared length", async () => {
        const exact = JSON.stringify("a".repeat(MAX_BODY_BYTES - 2));
        expect((await run(send(exact))).value?.json).toHaveLength(
            MAX_BODY_BYTES - 2,
        );
        expect((await run(send(`${exact} `))).reason).toBe("too_large");
        const endless = await run(
            repeat(
                `${JSON_HEAD}connection: close\r\n\r\n`,
                "a".repeat(4096),
                1,
            ),
        );
        expect(endless.reason).toBe("too_large");
        expect(endless.seen.closed).toBe(true);
    });

    test("a compressed body is refused, not inflated", async () => {
        const r = await run(
            send(gzipSync('{"a":1}'), `${JSON_HEAD}content-encoding: gzip\r\n`),
        );
        expect(r.reason).toBe("bad_encoding");
    });

    test("one deadline covers DNS and a slow body", async () => {
        let aborted = false;
        const slowDns = await run(send("{}"), {
            timeoutMs: 100,
            resolve: (_host, signal) => {
                signal.addEventListener("abort", () => (aborted = true));
                return new Promise(() => {});
            },
        });
        expect(slowDns.reason).toBe("timeout");
        expect(aborted).toBe(true);
        expect(slowDns.dialed).toHaveLength(0);
        const drip = await run(
            repeat(`${JSON_HEAD}connection: close\r\n\r\n`, " ", 20),
            { timeoutMs: 200 },
        );
        expect(drip.reason).toBe("timeout");
        expect(drip.seen.closed).toBe(true);
    });

    test("a stream of interim responses is cut off before the deadline", async () => {
        const started = performance.now();
        const r = await run(
            repeat("", "HTTP/1.1 103 Early Hints\r\nlink: </a>\r\n\r\n", 5),
            { timeoutMs: 5000 },
        );
        expect(r.reason).toBe("connect_failed");
        expect(performance.now() - started).toBeLessThan(2500);
    });

    test("other content types and broken bodies are refused", async () => {
        const html = "HTTP/1.1 200 OK\r\ncontent-type: text/html\r\n";
        expect((await run(send("{}", html))).reason).toBe("bad_content_type");
        expect((await run(send("<html>"))).reason).toBe("bad_json");
        expect((await run(send(Buffer.from([0x22, 0xff, 0x22])))).reason).toBe(
            "bad_json",
        );
        const short = await run(
            (s) => void s.end(`${JSON_HEAD}content-length: 100\r\n\r\n{}`),
        );
        expect(short.reason).toBe("truncated");
    });
});
