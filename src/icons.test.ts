// The site's icons are a self-hosted subset of Font Awesome
// (scripts/gen-icons.ts): only the icons the sources name are in
// public/icons.svg and have a rule in public/styles.css. An icon class added
// without re-running the generator would render as nothing, so these fail
// until it is run.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
    iconSelector,
    scanIcons,
    sourceTexts,
    viewId,
    type IconStyle,
} from "../scripts/gen-icons.js";
import { assetHash, assetFilePath } from "./asset-version.js";

const styles = readFileSync(assetFilePath("/styles.css"), "utf8");
const block = styles.slice(
    styles.indexOf("/* @icons:begin"),
    styles.indexOf("/* @icons:end */"),
);
const sprite = readFileSync(assetFilePath("/icons.svg"), "utf8");

/** Every icon rule in the generated block: selector -> sprite view id. */
const RULES = new Map(
    [
        ...block.matchAll(
            /^(\.[\w.-]+) \{\n {4}--fa-icon: url\("\/icons\.svg\?v=([0-9a-f]+)#([\w-]+)"\);/gm,
        ),
    ].map((m) => [m[1]!, { hash: m[2]!, view: m[3]! }]),
);

/** The rule an icon class resolves to, as the CSS cascade would pick it. */
function ruleFor(name: string, style: IconStyle) {
    return (
        RULES.get(iconSelector(style, name)) ??
        // A solid/brands rule also draws an icon written with another style
        // class; only regular has its own selector.
        RULES.get(`.${name}`)
    );
}

/** The icons in one class attribute that no rule draws, as "style name". An
 *  attribute without a style class names none. */
function iconsWithoutRule(cls: string): string[] {
    const tokens = cls.split(/\s+/);
    const style = (["regular", "brands", "solid"] as IconStyle[]).find((s) =>
        tokens.includes(`fa-${s}`),
    );
    if (!style) return [];
    return tokens
        .filter((t) => /^fa-/.test(t) && t !== `fa-${style}`)
        .filter((t) => !ruleFor(t, style))
        .map((t) => `${style} ${t}`);
}

describe("Font Awesome subset", () => {
    test("the generated block has icon rules", () => {
        expect(RULES.size).toBeGreaterThan(50);
    });

    test("every icon a source names has a rule and a sprite view", async () => {
        const missing: string[] = [];
        for (const [path, text] of await sourceTexts()) {
            const use = scanIcons([text]);
            for (const name of use.names) {
                const styles = use.styled.get(name) ?? new Set(["solid"]);
                for (const style of styles as Set<IconStyle>) {
                    const rule = ruleFor(name, style);
                    if (!rule || !sprite.includes(`<view id="${rule.view}"`))
                        missing.push(`${path}: ${style} ${name}`);
                }
            }
        }
        expect(missing).toEqual([]);
    });

    test("every icon class in the generated pages has a rule", async () => {
        const missing = new Set<string>();
        const pages = await Array.fromAsync(
            new Bun.Glob("public/**/*.html").scan("."),
        );
        for (const path of pages) {
            if (path.replace(/\\/g, "/").startsWith("public/widgets/"))
                continue;
            const html = await Bun.file(path).text();
            for (const [, cls] of html.matchAll(/class="([^"]*\bfa-[^"]*)"/g)) {
                for (const icon of iconsWithoutRule(cls!)) missing.add(icon);
            }
        }
        expect([...missing]).toEqual([]);
    });

    test("every rule points at a view of the current sprite", () => {
        const hash = assetHash(sprite);
        for (const [selector, { hash: h, view }] of RULES) {
            expect({ selector, h }).toEqual({ selector, h: hash });
            expect(sprite).toContain(`<view id="${view}"`);
        }
    });

    test("scanIcons reads classes, styles and built names, not custom properties", () => {
        const use = scanIcons([
            `<i class="fa-brands fa-github"></i>`,
            `<i class="fa-regular fa-copy">`,
            `el("i", { class: "fa-solid " + name }); faIcon("fa-play")`,
            `.x i { --fa-icon: url(a); --fa-w: 1; width: var(--fa-width); }`,
            `{ icon: "fa-heart-pulse" }`,
        ]);
        expect([...use.names].sort()).toEqual([
            "fa-copy",
            "fa-github",
            "fa-heart-pulse",
            "fa-play",
        ]);
        expect(use.styled.get("fa-github")).toEqual(new Set(["brands"]));
        expect(use.styled.get("fa-copy")).toEqual(new Set(["regular"]));
        expect(use.styled.has("fa-play")).toBe(false);
        expect(viewId("regular", "fa-copy")).toBe("regular-copy");
    });

    test("a missing icon is caught", () => {
        const use = scanIcons([`<i class="fa-solid fa-not-a-real-icon">`]);
        expect(ruleFor([...use.names][0]!, "solid")).toBeUndefined();
    });
});
