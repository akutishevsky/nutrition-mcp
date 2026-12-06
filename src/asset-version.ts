// Content-hash versioning for the site's first-party CSS and JS
// (public/styles.css, site.js, dashboard.js, wrapped.js).
//
// The page generators (scripts/site-partials.ts, gen-dashboard.ts,
// gen-wrapped.ts) write each tag as `/styles.css?v=<hash>`, where the hash is
// of the file's bytes on disk at generation time. The server serves the same
// files from memory (re-read only when the file's mtime changes), hashes the
// bytes it actually serves, and:
//
//   - `?v=` equal to that hash, over https: `public, max-age=31536000,
//     immutable`, so browsers and Cloudflare keep it for good (a new file
//     means a new URL). Over plain http (a localhost dev server) `no-cache`
//     instead, so an edited file shows on the next reload once the server
//     sees it, even before gen:all re-stamps the pages;
//   - a `?v=` that names other bytes (a page generated against an older or
//     newer file, e.g. one container of a rolling deploy answering for the
//     other's HTML): `no-store`, so no cache ever keeps the wrong bytes
//     under a versioned URL;
//   - no `?v=` at all: `public, max-age=300`;
//   - either way a strong ETag, and a matching If-None-Match gets a 304.
//
// Because the server hashes what it serves rather than trusting the pages, a
// page whose version no longer matches (scripts/depersonalize.ts rewrites
// public/site.js after gen:all, and re-stamps the pages with
// restampAssetVersions; a half-finished local edit) only loses the long
// cache, never gets the wrong bytes under an immutable URL.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Context } from "hono";
import { isHttpsRequest } from "./url.js";

/** The versioned assets and the Content-Type each is served with. */
export const VERSIONED_ASSETS = {
    "/styles.css": "text/css",
    "/site.js": "text/javascript; charset=utf-8",
    "/dashboard.js": "text/javascript; charset=utf-8",
    "/wrapped.js": "text/javascript; charset=utf-8",
} as const;

export type VersionedAsset = keyof typeof VERSIONED_ASSETS;

/** public/, resolved from this file so generators and server agree. */
export const PUBLIC_DIR = join(import.meta.dir, "..", "public");

export const IMMUTABLE_CACHE = "public, max-age=31536000, immutable";
export const SHORT_CACHE = "public, max-age=300";
/** A matching `?v=` over plain http (local dev): always revalidate. */
export const DEV_CACHE = "no-cache";
/** A `?v=` that names other bytes than the ones served. */
export const MISMATCH_CACHE = "no-store";

/** Hex length of a version: 40 bits, plenty for four files. */
const HASH_LENGTH = 10;

/** The version of some bytes: the first 10 hex digits of their SHA-256. */
export function assetHash(bytes: Uint8Array | string): string {
    return new Bun.CryptoHasher("sha256")
        .update(bytes)
        .digest("hex")
        .slice(0, HASH_LENGTH);
}

/** Where `asset` lives on disk under `dir`. */
export function assetFilePath(
    asset: VersionedAsset,
    dir: string = PUBLIC_DIR,
): string {
    return join(dir, asset.slice(1));
}

/**
 * `asset` with its current version, e.g. `/styles.css?v=1a2b3c4d5e`. Reads
 * the file synchronously: generators call it while building their templates.
 */
export function versionedAssetUrl(
    asset: VersionedAsset,
    dir: string = PUBLIC_DIR,
): string {
    return `${asset}?v=${assetHash(readFileSync(assetFilePath(asset, dir)))}`;
}

/**
 * Rewrites the `?v=` of every versioned asset's `href="…"` / `src="…"` in
 * `html` to the hash in `hashes` (assets not in `hashes` are left alone).
 * For scripts that change an asset after the pages were generated.
 */
export function restampAssetVersions(
    html: string,
    hashes: Partial<Record<VersionedAsset, string>>,
): string {
    return html.replace(
        /((?:href|src)=")(\/[\w.-]+)\?v=[0-9a-f]+"/g,
        (whole, attr: string, asset: string) => {
            const hash = hashes[asset as VersionedAsset];
            return hash ? `${attr}${asset}?v=${hash}"` : whole;
        },
    );
}

/** True when an If-None-Match header names `etag` (weak or strong, or `*`). */
export function ifNoneMatchHits(
    header: string | undefined,
    etag: string,
): boolean {
    if (!header) return false;
    return header
        .split(",")
        .map((t) => t.trim().replace(/^W\//, ""))
        .some((t) => t === "*" || t === etag);
}

export interface AssetHandlerDeps {
    /** Reads the file's bytes; defaults to Bun.file under PUBLIC_DIR. */
    readFile?: (path: string) => Promise<Uint8Array>;
    /**
     * The file's modification time, checked on every request so an edited
     * file is re-read. Defaults to Bun.file's lastModified, or to a constant
     * when `readFile` is injected without one.
     */
    mtime?: (path: string) => number;
    dir?: string;
}

/** The Cache-Control for a request carrying `v` for bytes hashing to `hash`. */
export function assetCacheControl(
    v: string | undefined,
    hash: string,
    https: boolean,
): string {
    if (v === undefined) return SHORT_CACHE;
    if (v !== hash) return MISMATCH_CACHE;
    return https ? IMMUTABLE_CACHE : DEV_CACHE;
}

/**
 * The route handler for one versioned asset. The file is read and hashed on
 * the first request and kept in memory until its mtime changes; a failed
 * read is not cached and throws to the app's error handler (500), as the
 * uncached read did.
 */
export function createAssetHandler(
    asset: VersionedAsset,
    deps: AssetHandlerDeps = {},
) {
    const readFile =
        deps.readFile ?? ((path: string) => Bun.file(path).bytes());
    const mtime =
        deps.mtime ??
        (deps.readFile
            ? () => 0
            : (path: string) => Bun.file(path).lastModified);
    const path = assetFilePath(asset, deps.dir);
    let cached: {
        body: ArrayBuffer;
        hash: string;
        etag: string;
        mtime: number;
    } | null = null;
    const load = async () => {
        const m = mtime(path);
        if (cached && cached.mtime === m) return cached;
        const bytes = await readFile(path);
        const hash = assetHash(bytes);
        // A copy in its own ArrayBuffer: exactly the bytes hashed.
        cached = {
            body: new Uint8Array(bytes).buffer,
            hash,
            etag: `"${hash}"`,
            mtime: m,
        };
        return cached;
    };
    return async (c: Context) => {
        const { body, hash, etag } = await load();
        const cacheControl = assetCacheControl(
            c.req.query("v"),
            hash,
            isHttpsRequest(c),
        );
        if (ifNoneMatchHits(c.req.header("if-none-match"), etag)) {
            return c.body(null, 304, {
                ETag: etag,
                "Cache-Control": cacheControl,
            });
        }
        return c.body(body, 200, {
            "Content-Type": VERSIONED_ASSETS[asset],
            ETag: etag,
            "Cache-Control": cacheControl,
        });
    };
}
