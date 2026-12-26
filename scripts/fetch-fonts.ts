/**
 * Self-hosts the site's text fonts. Fetches the Google Fonts css2 stylesheets
 * the site used to link (Urbanist, Geist Mono, and Mulish for /uk) with a
 * current Chrome User-Agent, so Google answers with variable woff2 files cut
 * into unicode-range subsets, keeps only the subsets the site's ten languages
 * need, and writes:
 *
 *   - public/fonts/<family>-<style>-<subset>.<hash>.woff2 — the files, named
 *     by content hash so src/index.ts can serve them `immutable` (a new file
 *     is a new URL). Stale files from an earlier run are removed.
 *   - the `@font-face` block between the `@fonts:begin` / `@fonts:end`
 *     markers in public/styles.css: the real faces (same unicode-range
 *     subsets, font-display: swap) plus metric-matched fallback faces over
 *     a local system font, so the swap to the web font does not move text.
 *
 * Run by hand, then `bun run format` (the block is written unformatted) and
 * `bun run gen:all`, and commit the results: `bun run scripts/fetch-fonts.ts`.
 * Nothing at build or run time talks to Google.
 *
 * Fallback metrics. Each fallback face is a local font (Arial for the two
 * sans families, Courier New for Geist Mono) with:
 *
 *   size-adjust       = web font width / local font width, for the same text
 *   ascent-override   = web hhea ascender / unitsPerEm / size-adjust
 *   descent-override  = |web hhea descender| / unitsPerEm / size-adjust
 *   line-gap-override = web hhea lineGap / unitsPerEm / size-adjust
 *
 * The overrides are divided by size-adjust because the browser scales the
 * overridden metrics by it as well. The vertical metrics are read from the
 * downloaded files below (readVerticalMetrics). The width ratios are
 * WIDTH_RATIOS: measured in Chrome with canvas measureText over SAMPLE_TEXT
 * (the web font loaded via FontFace, the local font via local()), per weight,
 * because a variable font's advance widths change with weight and the hmtx
 * table only holds the default instance. Re-measure them if a font changes.
 */

import { brotliDecompressSync } from "node:zlib";
import { readdirSync, unlinkSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { assetHash, PUBLIC_DIR } from "../src/asset-version.js";

const CHROME_UA =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";

const CSS2 = "https://fonts.googleapis.com/css2";

/**
 * What to fetch, and which subsets to keep. The site's languages are en de
 * es fr nl it (latin), pl tr (latin-ext: ł ś ż, ş ğ ı), uk (cyrillic; the
 * basic block holds і ї є, and ґ at U+0490) and ja (system fonts, see
 * public/styles.css). Urbanist has no Cyrillic, so /uk chains Mulish after
 * it for the Cyrillic glyphs only; Mulish's Latin subsets are never used.
 */
const REQUESTS: { query: string; keep: Record<string, string[]> }[] = [
    {
        query: "family=Urbanist:ital,wght@0,400..900;1,400",
        keep: { Urbanist: ["latin", "latin-ext"] },
    },
    {
        query: "family=Geist+Mono:wght@400..700",
        keep: { "Geist Mono": ["latin", "latin-ext", "cyrillic"] },
    },
    {
        query: "family=Mulish:ital,wght@0,400..900;1,400",
        keep: { Mulish: ["cyrillic"] },
    },
];

/**
 * Representative text for the width ratio: a pangram plus the site's own
 * English hero and body copy, so the letter mix is what the page sets.
 */
export const SAMPLE_TEXT =
    "The quick brown fox jumps over the lazy dog. Track your nutrition by talking to your AI. Connect Claude or ChatGPT, then just say what you ate. Calories and macros, logged automatically. Quick install Support 0123456789";

/** Mulish only ever sets Cyrillic, so its ratio is measured on /uk's copy. */
export const SAMPLE_TEXT_UK =
    "Відстежуйте харчування, просто розмовляючи з вашим ШІ. Підключіть Claude або ChatGPT і скажіть, що ви з'їли. Калорії та макроси записуються автоматично. Швидке встановлення Підтримати";

/**
 * web width / local width over SAMPLE_TEXT (Mulish: SAMPLE_TEXT_UK),
 * measured in desktop Chrome on macOS on 2026-12-07 (see the header
 * comment). Regular faces cover weights 100-550 over the local regular and
 * were measured at 400 (body copy; 500 measures within 1%); bold faces
 * cover 551-1000 over the local bold and were measured at 800 (the
 * headings, where a reflow moves the most; 700 is within 1%).
 */
const WIDTH_RATIOS = {
    Urbanist: { regular: 0.9763, bold: 0.9528, local: "Arial" },
    Mulish: { regular: 1.0381, bold: 1.0302, local: "Arial" },
    "Geist Mono": { regular: 0.9998, bold: 0.9998, local: "Courier New" },
} as const;

/** Local font names per fallback, tried in order (metric-compatible clones last). */
const LOCAL_SRC: Record<string, { regular: string[]; bold: string[] }> = {
    Arial: {
        regular: ["Arial", "ArialMT", "Arimo", "Liberation Sans"],
        bold: [
            "Arial Bold",
            "Arial-BoldMT",
            "Arimo Bold",
            "Liberation Sans Bold",
        ],
    },
    "Courier New": {
        regular: [
            "Courier New",
            "CourierNewPSMT",
            "Cousine",
            "Liberation Mono",
        ],
        bold: [
            "Courier New Bold",
            "CourierNewPS-BoldMT",
            "Cousine Bold",
            "Liberation Mono Bold",
        ],
    },
};

interface Face {
    family: string;
    style: string;
    weight: string;
    subset: string;
    url: string;
    unicodeRange: string;
}

function parseCss(css: string): Face[] {
    const faces: Face[] = [];
    const re = /\/\*\s*([\w-]+)\s*\*\/\s*@font-face\s*\{([^}]*)\}/g;
    for (const [, subset, body] of css.matchAll(re)) {
        const get = (prop: string) =>
            body!.match(new RegExp(`${prop}:\\s*([^;]+);`))?.[1]?.trim() ?? "";
        faces.push({
            family: get("font-family").replace(/['"]/g, ""),
            style: get("font-style"),
            weight: get("font-weight"),
            subset: subset!,
            url: get("src").match(/url\(([^)]+)\)/)?.[1] ?? "",
            unicodeRange: get("unicode-range"),
        });
    }
    return faces;
}

/** WOFF2's UIntBase128. */
function readBase128(b: Uint8Array, pos: { i: number }): number {
    let v = 0;
    for (let n = 0; n < 5; n++) {
        const byte = b[pos.i++]!;
        v = v * 128 + (byte & 0x7f);
        if (!(byte & 0x80)) return v;
    }
    throw new Error("bad UIntBase128");
}

const KNOWN_TAGS = [
    "cmap", "head", "hhea", "hmtx", "maxp", "name", "OS/2", "post", "cvt ",
    "fpgm", "glyf", "loca", "prep", "CFF ", "VORG", "EBDT", "EBLC", "gasp",
    "hdmx", "kern", "LTSH", "PCLT", "VDMX", "vhea", "vmtx", "BASE", "GDEF",
    "GPOS", "GSUB", "EBSC", "JSTF", "MATH", "CBDT", "CBLC", "COLR", "CPAL",
    "SVG ", "sbix", "acnt", "avar", "bdat", "bloc", "bsln", "cvar", "fdsc",
    "feat", "fmtx", "fvar", "gvar", "hsty", "just", "lcar", "mort", "morx",
    "opbd", "prop", "trak", "Zapf", "Silf", "Glat", "Gloc", "Feat", "Sill",
]; // prettier-ignore

export interface VerticalMetrics {
    unitsPerEm: number;
    ascender: number;
    descender: number;
    lineGap: number;
}

/**
 * unitsPerEm (head) and ascender / descender / lineGap (hhea) from a woff2
 * file. Both tables are stored untransformed, so they are plain slices of
 * the decompressed table stream, laid out in directory order.
 */
export function readVerticalMetrics(woff2: Uint8Array): VerticalMetrics {
    const dv = new DataView(woff2.buffer, woff2.byteOffset, woff2.byteLength);
    if (dv.getUint32(0) !== 0x774f4632) throw new Error("not a woff2 file");
    const numTables = dv.getUint16(12);
    const compressedLength = dv.getUint32(20);
    const pos = { i: 48 };
    const tables: { tag: string; offset: number; length: number }[] = [];
    let offset = 0;
    for (let t = 0; t < numTables; t++) {
        const flags = woff2[pos.i++]!;
        let tag = KNOWN_TAGS[flags & 0x3f];
        if ((flags & 0x3f) === 63) {
            tag = String.fromCharCode(...woff2.subarray(pos.i, pos.i + 4));
            pos.i += 4;
        }
        const version = flags >> 6;
        const origLength = readBase128(woff2, pos);
        let length = origLength;
        const transformed =
            tag === "glyf" || tag === "loca" ? version !== 3 : version !== 0;
        if (transformed) length = readBase128(woff2, pos);
        tables.push({ tag: tag!, offset, length });
        offset += length;
    }
    const stream = brotliDecompressSync(
        woff2.subarray(pos.i, pos.i + compressedLength),
    );
    const table = (tag: string) => {
        const t = tables.find((x) => x.tag === tag);
        if (!t) throw new Error(`no ${tag} table`);
        return new DataView(
            stream.buffer,
            stream.byteOffset + t.offset,
            t.length,
        );
    };
    const head = table("head");
    const hhea = table("hhea");
    return {
        unitsPerEm: head.getUint16(18),
        ascender: hhea.getInt16(4),
        descender: hhea.getInt16(6),
        lineGap: hhea.getInt16(8),
    };
}

const pct = (n: number) => `${(n * 100).toFixed(2)}%`;

/**
 * The two fallback faces of `family`. `unicodeRange` is the web font's own
 * coverage: a fallback must not answer for characters the web font lacks,
 * or on /uk Arial would set the Cyrillic that should fall through to Mulish.
 */
export function fallbackFaces(
    family: string,
    m: VerticalMetrics,
    unicodeRange: string,
): string {
    const ratios = WIDTH_RATIOS[family as keyof typeof WIDTH_RATIOS];
    const local = LOCAL_SRC[ratios.local]!;
    const face = (kind: "regular" | "bold", weight: string) => {
        const s = ratios[kind];
        const src = local[kind].map((n) => `local("${n}")`).join(", ");
        return `@font-face {
    font-family: "${family} Fallback";
    font-style: normal;
    font-weight: ${weight};
    src: ${src};
    size-adjust: ${pct(s)};
    ascent-override: ${pct(m.ascender / m.unitsPerEm / s)};
    descent-override: ${pct(Math.abs(m.descender) / m.unitsPerEm / s)};
    line-gap-override: ${pct(m.lineGap / m.unitsPerEm / s)};
    unicode-range: ${unicodeRange};
}`;
    };
    return `${face("regular", "100 550")}
${face("bold", "551 1000")}`;
}

const slug = (s: string) => s.toLowerCase().replace(/\s+/g, "-");

/** Removes the woff2 files an earlier run left behind. */
function removeStaleFonts(fontsDir: string, written: Set<string>) {
    for (const file of readdirSync(fontsDir)) {
        if (file.endsWith(".woff2") && !written.has(file))
            unlinkSync(join(fontsDir, file));
    }
}

/** Writes `blocks` between the @fonts markers of public/styles.css. */
async function writeFontRules(blocks: string[]) {
    const stylesPath = join(PUBLIC_DIR, "styles.css");
    const styles = await Bun.file(stylesPath).text();
    const begin = "/* @fonts:begin";
    const end = "/* @fonts:end */";
    const a = styles.indexOf(begin);
    const b = styles.indexOf(end);
    if (a < 0 || b < a) throw new Error("styles.css has no @fonts markers");
    const headerEnd = styles.indexOf("*/", a) + 2;
    const next =
        styles.slice(0, headerEnd) +
        "\n" +
        blocks.join("\n") +
        "\n" +
        styles.slice(b);
    await Bun.write(stylesPath, next);
}

async function main() {
    const fontsDir = join(PUBLIC_DIR, "fonts");
    mkdirSync(fontsDir, { recursive: true });
    const written = new Set<string>();
    const blocks: string[] = [];
    const metrics = new Map<string, VerticalMetrics>();
    const ranges = new Map<string, string[]>();
    for (const req of REQUESTS) {
        const res = await fetch(`${CSS2}?${req.query}&display=swap`, {
            headers: { "User-Agent": CHROME_UA },
        });
        if (!res.ok) throw new Error(`css2 ${res.status}`);
        for (const f of parseCss(await res.text())) {
            if (!req.keep[f.family]?.includes(f.subset)) continue;
            const bytes = new Uint8Array(
                await (await fetch(f.url)).arrayBuffer(),
            );
            const name = `${slug(f.family)}-${f.style}-${f.subset}.${assetHash(bytes)}.woff2`;
            await Bun.write(join(fontsDir, name), bytes);
            written.add(name);
            if (f.style === "normal") {
                // Every subset of a family shares one set of vertical metrics.
                metrics.set(f.family, readVerticalMetrics(bytes));
                ranges.set(f.family, [
                    ...(ranges.get(f.family) ?? []),
                    f.unicodeRange,
                ]);
            }
            blocks.push(`/* ${f.family} ${f.style} ${f.weight}, ${f.subset} */
@font-face {
    font-family: "${f.family}";
    font-style: ${f.style};
    font-weight: ${f.weight};
    font-display: swap;
    src: url("/fonts/${name}") format("woff2");
    unicode-range: ${f.unicodeRange};
}`);
        }
    }
    removeStaleFonts(fontsDir, written);
    for (const [family, m] of metrics) {
        blocks.push(
            `/* ${family} metrics (hhea): unitsPerEm ${m.unitsPerEm}, ascender ${m.ascender}, descender ${m.descender}, lineGap ${m.lineGap} */
${fallbackFaces(family, m, ranges.get(family)!.join(", "))}`,
        );
    }
    await writeFontRules(blocks);
    console.log(`fonts: ${written.size} files, ${blocks.length} rules`);
}

if (import.meta.main) await main();
