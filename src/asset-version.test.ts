import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
    DEV_CACHE,
    IMMUTABLE_CACHE,
    MISMATCH_CACHE,
    SHORT_CACHE,
    VERSIONED_ASSETS,
    assetFilePath,
    FONT_FILE,
    PUBLIC_DIR,
    assetHash,
    createAssetHandler,
    createFontHandler,
    fontFileUrl,
    ifNoneMatchHits,
    restampAssetVersions,
    versionedAssetUrl,
    type VersionedAsset,
} from "./asset-version.js";
import { renderDashboard } from "../scripts/gen-dashboard.js";
import { renderWrapped } from "../scripts/gen-wrapped.js";
import {
    BASE_HEAD_ASSETS,
    SITE_SCRIPT,
    localeFontLinks,
} from "../scripts/site-partials.js";

const ASSETS = Object.keys(VERSIONED_ASSETS) as VersionedAsset[];
const UNVERSIONED =
    /(?:href|src)="\/(?:styles\.css|site\.js|dashboard\.js|wrapped\.js|partner\.js)"/;

function appFor(asset: VersionedAsset, bytes: string, reads = { n: 0 }) {
    const app = new Hono();
    app.get(
        asset,
        createAssetHandler(asset, {
            readFile: async () => {
                reads.n++;
                return new TextEncoder().encode(bytes);
            },
        }),
    );
    return app;
}

describe("assetHash", () => {
    test("is the first 10 hex digits of the SHA-256, the same for text and bytes", () => {
        const h = assetHash("body{}");
        expect(h).toMatch(/^[0-9a-f]{10}$/);
        expect(assetHash(new TextEncoder().encode("body{}"))).toBe(h);
        expect(assetHash("body{ }")).not.toBe(h);
    });
});

describe("createAssetHandler", () => {
    const body = "body { color: red }";
    const hash = assetHash(body);

    test("a ?v= matching the served bytes is cached for a year, immutable", async () => {
        const r = await appFor("/styles.css", body).request(
            `https://x/styles.css?v=${hash}`,
        );
        expect(r.status).toBe(200);
        expect(r.headers.get("Cache-Control")).toBe(IMMUTABLE_CACHE);
        expect(IMMUTABLE_CACHE).toBe("public, max-age=31536000, immutable");
        expect(r.headers.get("Content-Type")).toBe("text/css");
        expect(r.headers.get("ETag")).toBe(`"${hash}"`);
        expect(await r.text()).toBe(body);
    });

    test("a matching ?v= over plain http (local dev) is revalidated, not immutable", async () => {
        const app = appFor("/styles.css", body);
        const r = await app.request(`http://x/styles.css?v=${hash}`);
        expect(r.headers.get("Cache-Control")).toBe(DEV_CACHE);
        const proxied = await app.request(`http://x/styles.css?v=${hash}`, {
            headers: { "X-Forwarded-Proto": "https" },
        });
        expect(proxied.headers.get("Cache-Control")).toBe(IMMUTABLE_CACHE);
    });

    test("no ?v= gets the short cache; a ?v= naming other bytes is never stored", async () => {
        const app = appFor("/site.js", body);
        for (const [q, cc] of [
            ["", SHORT_CACHE],
            ["?v=0000000000", MISMATCH_CACHE],
            ["?v=", MISMATCH_CACHE],
            [`?v=${hash}x`, MISMATCH_CACHE],
        ] as const) {
            const r = await app.request(`https://x/site.js${q}`);
            expect({ q, status: r.status }).toEqual({ q, status: 200 });
            expect({ q, cc: r.headers.get("Cache-Control") }).toEqual({
                q,
                cc,
            });
            expect(r.headers.get("Content-Type")).toBe(
                "text/javascript; charset=utf-8",
            );
            expect(r.headers.get("ETag")).toBe(`"${hash}"`);
        }
    });

    test("a matching If-None-Match gets a bodiless 304 with the ETag and cache policy", async () => {
        const app = appFor("/dashboard.js", body);
        for (const inm of [`"${hash}"`, `W/"${hash}"`, `"zzz", "${hash}"`]) {
            const r = await app.request(`https://x/dashboard.js?v=${hash}`, {
                headers: { "If-None-Match": inm },
            });
            expect({ inm, status: r.status }).toEqual({ inm, status: 304 });
            expect(r.headers.get("ETag")).toBe(`"${hash}"`);
            expect(r.headers.get("Cache-Control")).toBe(IMMUTABLE_CACHE);
            expect(await r.text()).toBe("");
        }
        const stale = await app.request("http://x/dashboard.js", {
            headers: { "If-None-Match": `"${hash}"` },
        });
        expect(stale.status).toBe(304);
        expect(stale.headers.get("Cache-Control")).toBe(SHORT_CACHE);
        const miss = await app.request("http://x/dashboard.js", {
            headers: { "If-None-Match": '"other"' },
        });
        expect(miss.status).toBe(200);
        expect(await miss.text()).toBe(body);
    });

    test("reads the file once and serves it from memory", async () => {
        const reads = { n: 0 };
        const app = appFor("/wrapped.js", body, reads);
        await app.request("http://x/wrapped.js");
        await app.request(`http://x/wrapped.js?v=${hash}`);
        expect(reads.n).toBe(1);
    });

    test("re-reads the file when its mtime changes", async () => {
        let bytes = body;
        let mtime = 1;
        const app = new Hono();
        app.get(
            "/styles.css",
            createAssetHandler("/styles.css", {
                readFile: async () => new TextEncoder().encode(bytes),
                mtime: () => mtime,
            }),
        );
        const first = await app.request("https://x/styles.css");
        expect(first.headers.get("ETag")).toBe(`"${hash}"`);
        bytes = "body { color: blue }";
        const unchanged = await app.request("https://x/styles.css");
        expect(await unchanged.text()).toBe(body);
        mtime = 2;
        const edited = await app.request(
            `https://x/styles.css?v=${assetHash(bytes)}`,
        );
        expect(await edited.text()).toBe(bytes);
        expect(edited.headers.get("Cache-Control")).toBe(IMMUTABLE_CACHE);
    });

    test("a failed read is not cached", async () => {
        let fail = true;
        const app = new Hono();
        app.onError((_err, c) => c.text("error", 500));
        app.get(
            "/site.js",
            createAssetHandler("/site.js", {
                readFile: async () => {
                    if (fail) throw new Error("ENOENT");
                    return new TextEncoder().encode(body);
                },
            }),
        );
        expect((await app.request("http://x/site.js")).status).toBe(500);
        fail = false;
        expect((await app.request("http://x/site.js")).status).toBe(200);
    });
});

describe("ifNoneMatchHits", () => {
    test("matches strong, weak, lists and *; not absent or other tags", () => {
        expect(ifNoneMatchHits('"a"', '"a"')).toBe(true);
        expect(ifNoneMatchHits('W/"a"', '"a"')).toBe(true);
        expect(ifNoneMatchHits('"b" , "a"', '"a"')).toBe(true);
        expect(ifNoneMatchHits("*", '"a"')).toBe(true);
        expect(ifNoneMatchHits(undefined, '"a"')).toBe(false);
        expect(ifNoneMatchHits('"b"', '"a"')).toBe(false);
    });
});

describe("versioned URLs in the generated pages", () => {
    const current = (asset: VersionedAsset) =>
        assetHash(readFileSync(assetFilePath(asset)));

    test("versionedAssetUrl carries the hash of the file on disk", () => {
        for (const asset of ASSETS)
            expect(versionedAssetUrl(asset)).toBe(
                `${asset}?v=${current(asset)}`,
            );
    });

    test("the shared head and site script tags carry ?v=<hash of the file>", () => {
        expect(BASE_HEAD_ASSETS).toContain(
            `<link rel="stylesheet" href="/styles.css?v=${current("/styles.css")}" />`,
        );
        expect(SITE_SCRIPT).toContain(
            `<script src="/site.js?v=${current("/site.js")}" defer></script>`,
        );
    });

    test("the dashboard page loads dashboard.js with its hash", () => {
        const html = renderDashboard("en");
        expect(html).toContain(
            `<script src="/dashboard.js?v=${current("/dashboard.js")}" defer></script>`,
        );
        expect(html).toContain(`/styles.css?v=${current("/styles.css")}"`);
        // No first-party asset is linked without a version.
        expect(html).not.toMatch(UNVERSIONED);
    });

    test("the Wrapped page loads wrapped.js with its hash", () => {
        for (const locale of ["en", "de"] as const) {
            const html = renderWrapped(locale);
            expect(html).toContain(
                `<script src="/wrapped.js?v=${current("/wrapped.js")}" defer></script>`,
            );
            expect(html).toContain(`/site.js?v=${current("/site.js")}"`);
            expect(html).not.toMatch(UNVERSIONED);
        }
    });

    test("every generated page on disk links the assets at their current hash", async () => {
        const pages = await Array.fromAsync(
            new Bun.Glob("public/**/*.html").scan("."),
        );
        let checked = 0;
        for (const path of pages) {
            const norm = path.replace(/\\/g, "/");
            if (norm.startsWith("public/widgets/")) continue;
            const html = await Bun.file(path).text();
            for (const m of html.matchAll(
                /(?:href|src)="(\/(?:styles\.css|site\.js|dashboard\.js|wrapped\.js))(\?v=[0-9a-f]*)?"/g,
            )) {
                const asset = m[1] as VersionedAsset;
                checked++;
                expect(`${norm}: ${m[0]}`).toBe(
                    `${norm}: ${m[0].slice(0, m[0].indexOf("=") + 1)}"${asset}?v=${current(asset)}"`,
                );
            }
        }
        // gen:all runs before the tests in CI; locally the pages may be absent.
        if (pages.length) expect(checked).toBeGreaterThan(0);
    });
});

describe("restampAssetVersions", () => {
    test("rewrites only the versioned assets' tags, to the given hashes", () => {
        const html = [
            '<link rel="stylesheet" href="/styles.css?v=aaaaaaaaaa" />',
            '<script src="/site.js?v=bbbbbbbbbb" defer></script>',
            '<script src="/wrapped.js?v=cccccccccc" defer></script>',
            '<script src="/other.js?v=dddddddddd"></script>',
            "<p>/site.js?v=bbbbbbbbbb in prose</p>",
        ].join("\n");
        const out = restampAssetVersions(html, {
            "/site.js": "1111111111",
            "/styles.css": "2222222222",
        });
        expect(out).toBe(
            [
                '<link rel="stylesheet" href="/styles.css?v=2222222222" />',
                '<script src="/site.js?v=1111111111" defer></script>',
                '<script src="/wrapped.js?v=cccccccccc" defer></script>',
                '<script src="/other.js?v=dddddddddd"></script>',
                "<p>/site.js?v=bbbbbbbbbb in prose</p>",
            ].join("\n"),
        );
    });
});

describe("self-hosted fonts", () => {
    const FONTS = join(PUBLIC_DIR, "fonts");
    const files = readdirSync(FONTS).filter((f) => f.endsWith(".woff2"));
    const styles = readFileSync(assetFilePath("/styles.css"), "utf8");

    test("each file is named by the hash of its bytes", () => {
        expect(files.length).toBeGreaterThan(0);
        for (const f of files) {
            const m = FONT_FILE.exec(f);
            expect({ f, ok: !!m }).toEqual({ f, ok: true });
            expect({
                f,
                hash: assetHash(readFileSync(join(FONTS, f))),
            }).toEqual({ f, hash: m![2]! });
        }
    });

    test("styles.css names only files that exist, and uses every file", () => {
        const named = [
            ...styles.matchAll(
                /url\("\/fonts\/([^"]+)"\)\s*format\("woff2"\)/g,
            ),
        ].map((m) => m[1]!);
        expect(named.sort()).toEqual([...files].sort());
        // Every real face swaps; fallback faces are local fonts.
        const faces = styles.match(/@font-face \{[^}]*\}/g) ?? [];
        for (const face of faces) {
            if (face.includes("/fonts/"))
                expect(face).toContain("font-display: swap;");
            else expect(face).toMatch(/src:\s*local\(/);
        }
    });

    test("the head preloads Urbanist's Latin face with crossorigin; /uk adds Mulish", () => {
        const urbanist = fontFileUrl("urbanist-normal-latin");
        expect(BASE_HEAD_ASSETS).toContain(`href="${urbanist}"`);
        expect(BASE_HEAD_ASSETS).toMatch(
            /rel="preload"\s+href="\/fonts\/urbanist-normal-latin\.[0-9a-f]{10}\.woff2"\s+as="font"\s+type="font\/woff2"\s+crossorigin/,
        );
        expect(localeFontLinks("uk")).toContain(
            `href="${fontFileUrl("mulish-normal-cyrillic")}"`,
        );
        expect(localeFontLinks("en")).toBe("");
        expect(localeFontLinks("ja")).toBe("");
        expect(() => fontFileUrl("no-such-font")).toThrow();
    });

    test("no page head loads a third-party font or icon origin", () => {
        for (const html of [
            BASE_HEAD_ASSETS,
            localeFontLinks("uk"),
            renderDashboard("en"),
            renderWrapped("uk"),
        ]) {
            expect(html).not.toMatch(
                /fonts\.googleapis\.com|fonts\.gstatic\.com|cdn\.jsdelivr\.net/,
            );
        }
    });
});

describe("createFontHandler", () => {
    const BYTES = new TextEncoder().encode("wOF2 fake font");
    const HASH = assetHash(BYTES);
    const reads = { n: 0 };
    const app = new Hono();
    app.get(
        "/fonts/:file",
        createFontHandler({
            readFile: async (path) => {
                if (!path.endsWith(`a-font.${HASH}.woff2`)) throw new Error();
                reads.n++;
                return BYTES;
            },
        }),
    );

    test("serves font/woff2, immutable over https when the name's hash matches", async () => {
        const r = await app.request(`https://x/fonts/a-font.${HASH}.woff2`);
        expect(r.status).toBe(200);
        expect(r.headers.get("Content-Type")).toBe("font/woff2");
        expect(r.headers.get("Cache-Control")).toBe(IMMUTABLE_CACHE);
        expect(r.headers.get("ETag")).toBe(`"${HASH}"`);
        expect(new Uint8Array(await r.arrayBuffer())).toEqual(BYTES);
        const dev = await app.request(`http://x/fonts/a-font.${HASH}.woff2`);
        expect(dev.headers.get("Cache-Control")).toBe(DEV_CACHE);
        expect(reads.n).toBe(1);
    });

    test("a matching If-None-Match gets a 304", async () => {
        const r = await app.request(`https://x/fonts/a-font.${HASH}.woff2`, {
            headers: { "if-none-match": `"${HASH}"` },
        });
        expect(r.status).toBe(304);
    });

    test("bad names and missing files are 404s", async () => {
        for (const name of [
            "a-font.woff2",
            "a-font.0123456789.ttf",
            "..%2Fstyles.css",
            "missing.0123456789.woff2",
        ]) {
            const r = await app.request(`https://x/fonts/${name}`);
            expect({ name, status: r.status }).toEqual({ name, status: 404 });
        }
    });

    test("the real route serves a real file", async () => {
        const real = new Hono();
        real.get("/fonts/:file", createFontHandler());
        const url = fontFileUrl("urbanist-normal-latin");
        const r = await real.request(`https://x${url}`);
        expect(r.status).toBe(200);
        expect(r.headers.get("Cache-Control")).toBe(IMMUTABLE_CACHE);
        expect(MISMATCH_CACHE).not.toBe(IMMUTABLE_CACHE);
    });
});
