/**
 * The site's icons: a self-hosted subset of Font Awesome Free 7.2.0 holding
 * only the icons the site uses, in place of the 263 kB CDN stylesheet and
 * icon fonts it used to load from cdn.jsdelivr.net.
 *
 * The markup stays Font Awesome's (`<i class="fa-solid fa-check">`). This
 * script finds every icon class the sources use (usedIcons), fetches each
 * icon's SVG once from the pinned package on jsDelivr, and writes:
 *
 *   - public/icons.svg: one sprite, every icon side by side with a `<view>`
 *     per icon (`#solid-check`), served as a versioned asset
 *     (src/asset-version.ts), so one cached request draws every icon;
 *   - the block between the `@icons:begin` / `@icons:end` markers in
 *     public/styles.css: Font Awesome's base rules and one rule per icon
 *     setting `--fa-icon` (the sprite view) and `--fa-w` (its width in em).
 *
 * Each icon is a mask over `currentColor` on the `<i>`'s ::before, so icons
 * follow `color` and `font-size` exactly as the font glyphs did. Geometry
 * matches FA 7's webfont: its em is 512 units with ascent 448 and descent
 * 64, every SVG's viewBox is `0 0 <advance> 512`, so a 1em-tall box set
 * 0.125em below the baseline covers the glyph's em box, and the `<i>` is
 * FA 7's fixed 1.25em wide (`--fa-width`) with the glyph centred.
 *
 * An SVG fragment view in a CSS image works in every browser the site
 * supports (Safari / iOS 11.3+, Chrome 50+, Firefox 15+), and keeps the
 * CSP's img-src at 'self' (a data: URI per icon would need `img-src data:`).
 *
 * Run by hand after adding an icon, then `bun run format` (the block is
 * written unformatted) and `bun run gen:all`, and commit both files:
 *   bun run scripts/gen-icons.ts
 * src/icons.test.ts fails while a source uses an icon the subset lacks.
 */

import { Glob } from "bun";
import { join } from "node:path";
import {
    PUBLIC_DIR,
    assetHash,
    versionedAssetUrl,
} from "../src/asset-version.js";

export const FA_VERSION = "7.2.0";
const FA_SVGS = `https://cdn.jsdelivr.net/npm/@fortawesome/fontawesome-free@${FA_VERSION}/svgs`;

export type IconStyle = "solid" | "regular" | "brands";
const STYLES: IconStyle[] = ["solid", "regular", "brands"];

/** Font Awesome classes that are not icons. */
const NOT_ICONS = new Set([
    "fa-solid",
    "fa-regular",
    "fa-brands",
    "fa-classic",
    "fa-fw",
    "fa-width-auto",
    "fa-width-fixed",
]);

const ROOT = join(import.meta.dir, "..");

/**
 * Where icon classes can appear: the page generators and their data, the
 * client scripts (which also build class names, e.g. wrapped.js's
 * `"fa-solid " + name`), the copy that names icons, and the widgets.
 */
const SOURCE_GLOBS = [
    "scripts/**/*.{ts,js}",
    "src/**/*.ts",
    "public/site.js",
    "public/dashboard.js",
    "public/wrapped.js",
    "public/partner.js",
    "public/widgets/src/**/*.{ts,js,html,css}",
];
/** This script and its test name icons only as examples. */
const SKIP = [/\.test\.ts$/, /^scripts\/gen-icons\.ts$/];

// `fa-name` not preceded by a word character or hyphen, so the custom
// properties `--fa-icon` / `--fa-w` are not read as icons.
const TOKEN = /(?<![\w-])fa-[a-z0-9]+(?:-[a-z0-9]+)*/g;
const PAIR =
    /(?<![\w-])fa-(solid|regular|brands)\s+(fa-[a-z0-9]+(?:-[a-z0-9]+)*)/g;

export interface IconUse {
    /** Icon classes, e.g. "fa-check", in first-seen order. */
    names: Set<string>;
    /** Icons that appear next to an explicit style class. */
    styled: Map<string, Set<IconStyle>>;
}

/** Collects icon classes from `texts`. */
export function scanIcons(texts: Iterable<string>): IconUse {
    const names = new Set<string>();
    const styled = new Map<string, Set<IconStyle>>();
    for (const text of texts) {
        for (const [t] of text.matchAll(TOKEN))
            if (!NOT_ICONS.has(t)) names.add(t);
        for (const [, style, name] of text.matchAll(PAIR)) {
            if (NOT_ICONS.has(name!)) continue;
            if (!styled.has(name!)) styled.set(name!, new Set());
            styled.get(name!)!.add(style as IconStyle);
        }
    }
    return { names, styled };
}

/** The repo's source files that can name an icon, as [path, text]. */
export async function sourceTexts(): Promise<[string, string][]> {
    const out: [string, string][] = [];
    for (const pattern of SOURCE_GLOBS) {
        for await (const rel of new Glob(pattern).scan({ cwd: ROOT })) {
            if (SKIP.some((re) => re.test(rel))) continue;
            out.push([rel, await Bun.file(join(ROOT, rel)).text()]);
        }
    }
    return out;
}

/** The icons the sources use. */
export async function usedIcons(): Promise<IconUse> {
    return scanIcons((await sourceTexts()).map(([, t]) => t));
}

/** The sprite view id of an icon, e.g. "solid-check". */
export const viewId = (style: IconStyle, name: string) =>
    `${style}-${name.replace(/^fa-/, "")}`;

/**
 * The CSS rule selector for an icon: brands and solid icons by name alone
 * (they never share one); regular by both classes, so it wins over a solid
 * icon of the same name.
 */
export const iconSelector = (style: IconStyle, name: string) =>
    style === "regular" ? `.fa-regular.${name}` : `.${name}`;

/**
 * A sprite icon as a CSS `url()`, for page CSS that swaps or draws an icon
 * without an `<i>` (an open FAQ row's plus turned minus: `--fa-icon:
 * ${iconUrl("fa-minus")}`; an icon in a ::before). Pass the class name
 * spelled out, so usedIcons() finds it and the sprite keeps it.
 */
export function iconUrl(name: string, style: IconStyle = "solid"): string {
    return `url("${versionedAssetUrl("/icons.svg")}#${viewId(style, name)}")`;
}

async function fetchSvg(style: IconStyle, name: string) {
    const res = await fetch(`${FA_SVGS}/${style}/${name.slice(3)}.svg`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`${style}/${name}: HTTP ${res.status}`);
    const svg = await res.text();
    const box = svg.match(/viewBox="0 0 (\d+) (\d+)"/);
    if (!box || box[2] !== "512")
        throw new Error(`${style}/${name}: unexpected viewBox`);
    const paths = [...svg.matchAll(/<path[^>]*\sd="([^"]+)"/g)].map(
        (m) => m[1]!,
    );
    if (!paths.length) throw new Error(`${style}/${name}: no path`);
    return { width: Number(box[1]), paths };
}

/**
 * Some outlines overshoot the em box a little (the top of fa-star, fa-gear,
 * fa-lock), and the font glyph draws that ink. Each view, and the box the
 * mask is drawn in, reaches PAD_X / PAD_Y font units past the glyph's em box
 * on each side, with negative margins of the same size, so the ink shows
 * and layout is unchanged.
 */
export const PAD_X = 24;
export const PAD_Y = 64;
/** The pads in em, for CSS. */
export const PAD_X_EM = PAD_X / 512;
export const PAD_Y_EM = PAD_Y / 512;
/** Space between icons in the sprite, so no padded view shows a neighbour. */
const GAP = 4 * PAD_X;

interface Icon {
    style: IconStyle;
    name: string;
    width: number;
    paths: string[];
}

/** Fetches every used icon, by name, in each style it is used in. */
async function fetchIcons(use: IconUse): Promise<Icon[]> {
    const icons: Icon[] = [];
    for (const name of [...use.names].sort()) {
        const explicit = use.styled.get(name);
        // A name never written next to a style class (icon tables such as
        // `icon: "fa-heart-pulse"`) is solid if Font Awesome has a solid
        // one, else a brand.
        const wanted = explicit ? [...explicit] : ["solid", "brands"];
        let found = false;
        for (const style of STYLES.filter((s) => wanted.includes(s))) {
            const svg = await fetchSvg(style, name);
            if (!svg) continue;
            icons.push({ style, name, ...svg });
            found = true;
            if (!explicit) break;
        }
        if (!found) throw new Error(`${name}: not in Font Awesome Free`);
    }
    return icons;
}

async function main() {
    const icons = await fetchIcons(await usedIcons());

    let x = 0;
    const views: string[] = [];
    const shapes: string[] = [];
    for (const icon of icons) {
        const id = viewId(icon.style, icon.name);
        views.push(
            `<view id="${id}" viewBox="${x - PAD_X} ${-PAD_Y} ${icon.width + 2 * PAD_X} ${512 + 2 * PAD_Y}"/>`,
        );
        for (const d of icon.paths)
            shapes.push(`<path transform="translate(${x})" d="${d}"/>`);
        x += icon.width + GAP;
    }
    const sprite = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${x} 512">
<!-- Font Awesome Free ${FA_VERSION} by @fontawesome - https://fontawesome.com License - https://fontawesome.com/license/free (Icons: CC BY 4.0) Copyright 2026 Fonticons, Inc. -->
<!-- Generated by scripts/gen-icons.ts: the icons the site uses, one <view> each. -->
${views.join("\n")}
${shapes.join("\n")}
</svg>
`;
    await Bun.write(join(PUBLIC_DIR, "icons.svg"), sprite);
    const spriteUrl = versionedAssetUrl("/icons.svg");

    const rules = icons.map(
        (icon) =>
            `${iconSelector(icon.style, icon.name)} {
    --fa-icon: url("${spriteUrl}#${viewId(icon.style, icon.name)}");
    --fa-w: ${+(icon.width / 512).toFixed(4)};
}`,
    );
    const block = `/* Font Awesome Free ${FA_VERSION} subset: ${icons.length} icons in /icons.svg. */
.fa-solid,
.fa-regular,
.fa-brands {
    display: var(--fa-display, inline-block);
    width: var(--fa-width, 1.25em);
    font-style: normal;
    font-variant: normal;
    /* 0, not Font Awesome's 1: the line box is then exactly the ::before
       box, 1em tall with its baseline 0.875em down, like the glyph's in
       FA's font, whatever font the <i> inherits (an inherited font's own
       ascent/descent would otherwise stretch it), so baseline alignment in
       text, flex and grid matches the font version. */
    line-height: 0;
    text-align: center;
}
:is(.fa-solid, .fa-regular, .fa-brands)::before {
    content: "";
    display: inline-block;
    width: calc(var(--fa-w, 1) * 1em + ${2 * PAD_X_EM}em);
    height: ${1 + 2 * PAD_Y_EM}em;
    margin: -${PAD_Y_EM}em -${PAD_X_EM}em;
    vertical-align: -0.125em;
    background-color: currentColor;
    /* An icon with no rule stays blank, as it did with the icon font,
       instead of painting a solid currentColor box. */
    -webkit-mask: var(--fa-icon, linear-gradient(transparent, transparent))
        center / 100% 100% no-repeat;
    mask: var(--fa-icon, linear-gradient(transparent, transparent)) center /
        100% 100% no-repeat;
}
${rules.join("\n")}`;

    const stylesPath = join(PUBLIC_DIR, "styles.css");
    const styles = await Bun.file(stylesPath).text();
    const a = styles.indexOf("/* @icons:begin");
    const b = styles.indexOf("/* @icons:end */");
    if (a < 0 || b < a) throw new Error("styles.css has no @icons markers");
    const headerEnd = styles.indexOf("*/", a) + 2;
    await Bun.write(
        stylesPath,
        `${styles.slice(0, headerEnd)}\n${block}\n${styles.slice(b)}`,
    );
    console.log(
        `icons: ${icons.length} icons, sprite ${sprite.length} bytes (${assetHash(sprite)})`,
    );
}

if (import.meta.main) await main();
