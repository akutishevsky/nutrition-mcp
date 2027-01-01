import { test, expect } from "bun:test";
import { HTML_LANG, SITE_LOCALES, type SiteLocale } from "./routes.js";
import { INDEX } from "./copy/index.js";
import { LANDING_JS_PREPAINT, LANDING_SCRIPT } from "../scripts/gen-index.js";
import { LANDING_CSS } from "../scripts/landing-css.js";
import { THEME_PREPAINT } from "../scripts/site-partials.js";
import { assetHash } from "./asset-version.js";

// The landing page's inline JS lives as one hand-escaped string constant
// (LANDING_SCRIPT in scripts/gen-index.ts) that is embedded verbatim into all
// ten locales' index.html. Nothing else in the suite looks inside it, so
// every i18n fix in it was revertible without a red test.
//
// Two halves here, and the DOM-contract half is the load-bearing one. The
// script deliberately holds no copy of its own — one script serves ten
// pages, so any language it named in its own source would be wrong on nine
// of them. Instead it READS three things out of the markup the generator
// produced: <html lang> (drives every number and the clock), the translated
// word already sitting in #facts-live, and the translated caption in the
// .odo-cap span beside the odometer. Those are contracts between generator
// and script: rename .odo-cap, empty #facts-live, or drop lang= and the
// script silently degrades to English or to a broken locale with no error
// anywhere. The tests below pin them against the real generated HTML.

const collapse = (s: string) => s.replace(/\s+/g, " ").trim();

/** Only what the generator can emit; enough that a translation containing an
 *  ampersand or a quote does not read as a mismatch. */
function unescapeHtml(s: string): string {
    return s
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, "&");
}

const text = (s: string) => unescapeHtml(collapse(s));

function pathFor(locale: SiteLocale): string {
    return locale === "en"
        ? "./public/index.html"
        : `./public/${locale}/index.html`;
}

type Page = { locale: SiteLocale; path: string; html: string };

/** Whatever landing pages exist on disk — translation lands one locale at a
 *  time, so this walks reality rather than asserting a fixed count. */
async function landingPages(): Promise<Page[]> {
    const out: Page[] = [];
    for (const locale of SITE_LOCALES) {
        const path = pathFor(locale);
        if (await Bun.file(path).exists())
            out.push({ locale, path, html: await Bun.file(path).text() });
    }
    return out;
}

/** The formatter splits long tags as `<span class="x"\n    >text</span\n>`, so the
 *  closing `>` of the open tag cannot be assumed to sit on the same line. */
function spanText(html: string, attr: string): string | null {
    const m = html.match(
        new RegExp(`<span[^>]*${attr}[^>]*>([\\s\\S]*?)</span`),
    );
    return m ? text(m[1]!) : null;
}

/** The landing script is the one bare <script> block that wires the live
 *  stats panel; the others are the pre-paint theme shim and JSON-LD. */
function landingScript(html: string): string | null {
    for (const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
        const body = m[1]!;
        if (body.includes('getElementById("facts-live")')) return body;
    }
    return null;
}

/** The statement beginning at `start`, up to and including its terminator. */
function statementAt(script: string, start: string, end: string): string {
    const at = script.indexOf(start);
    if (at === -1) return "";
    const stop = script.indexOf(end, at + start.length);
    return stop === -1 ? "" : script.slice(at, stop + end.length);
}

test("there is a landing page and a landing script on every locale", async () => {
    const pages = await landingPages();
    expect(pages.length).toBeGreaterThan(0);
    for (const { path, html } of pages) {
        expect(`${path}: ${landingScript(html) !== null}`).toBe(
            `${path}: true`,
        );
    }
});

// ---------------------------------------------------------------- contracts

// NUM_LOCALE is `document.documentElement.lang || "en"`. Without the
// attribute every figure in the live stats panel and the clock beside
// it silently fall back to English grouping on all nine translated pages.
test("every landing page stamps its own <html lang>", async () => {
    for (const { locale, path, html } of await landingPages()) {
        const m = html.match(/<html[^>]*\slang="([^"]+)"/);
        expect(`${path}: ${m?.[1]}`).toBe(`${path}: ${HTML_LANG[locale]}`);
    }
});

// The script captures #facts-live's text before the first stats fetch and
// rebuilds the line from it. An empty node means the live line loses its
// label entirely on every locale, English included.
test("#facts-live carries this locale's own translated live label", async () => {
    for (const { locale, path, html } of await landingPages()) {
        const doc = INDEX[locale];
        expect(`${path}: ${!!doc}`).toBe(`${path}: true`);
        const found = spanText(html, 'id="facts-live"');
        expect(`${path}: ${found}`).toBe(
            `${path}: ${text(doc!.stats.liveLabel)}`,
        );
        expect(`${path}: ${(found ?? "").length > 0}`).toBe(`${path}: true`);
    }
});

// setOdometer copies this into the odometer's aria-label. Rename the class
// and every locale goes back to announcing "N calories tracked" in English
// to screen readers, with the page still looking perfect.
test("the odometer's caption sits in a .odo-cap span, translated", async () => {
    for (const { locale, path, html } of await landingPages()) {
        const doc = INDEX[locale];
        expect(`${path}: ${!!doc}`).toBe(`${path}: true`);
        expect(`${path}: ${spanText(html, 'class="odo-cap"')}`).toBe(
            `${path}: ${text(doc!.stats.calCaption)}`,
        );
    }
});

// The script reaches the caption via `el.parentNode.querySelector(".odo-cap")`
// — so it has to be a SIBLING of the odometer, not merely present somewhere.
// No intervening </div> between the two is exactly that, for this markup.
test("the .odo-cap span is a sibling of the odometer it captions", async () => {
    for (const { path, html } of await landingPages()) {
        const odo = html.indexOf('data-odo="total_calories"');
        const cap = html.indexOf('class="odo-cap"');
        expect(`${path}: ${odo !== -1 && cap > odo}`).toBe(`${path}: true`);
        const between = html.slice(odo, cap);
        expect(`${path}: ${between.includes("</div>")}`).toBe(`${path}: false`);
    }
});

// -------------------------------------------------------------- the script

async function theScript(): Promise<string> {
    const pages = await landingPages();
    const script = landingScript(pages[0]!.html);
    expect(script).not.toBeNull();
    return script!;
}

// One shared constant embedded ten times. Any divergence means a page was
// hand-edited or a generator run went half-finished.
test("the landing script is byte-identical on every locale", async () => {
    const pages = await landingPages();
    const first = landingScript(pages[0]!.html);
    for (const { path, html } of pages) {
        expect(`${path}: ${landingScript(html) === first}`).toBe(
            `${path}: true`,
        );
    }
});

test("the landing script reads its locale off <html lang>", async () => {
    const script = await theScript();
    expect(script).toContain(
        'var NUM_LOCALE = document.documentElement.lang || "en";',
    );
});

// fmtInt used to hardcode toLocaleString("en-US") and the clock used
// toLocaleTimeString([]), which follows the BROWSER rather than the page. A
// literal tag, an empty array, or `undefined` are all regressions.
test("the landing script never formats against a locale of its own", async () => {
    const script = await theScript();
    const calls = [
        ...script.matchAll(
            /\.toLocale(?:String|DateString|TimeString)\s*\(([^)]*)/g,
        ),
    ];
    expect(calls.length).toBeGreaterThan(0);
    const offenders = calls
        .map((c) => collapse(c[1]!))
        .filter((arg) => !arg.startsWith("NUM_LOCALE"));
    expect(`toLocale args not NUM_LOCALE: ${offenders.join(" | ")}`).toBe(
        "toLocale args not NUM_LOCALE: ",
    );
});

// One deliberate exception, do NOT "fix" it: /^en-US\b/i.test(navigator.language)
// picks the kg/lb default. That keys off the VISITOR's measurement system,
// not the page's language — a German speaker on a US machine still wants
// pounds — so it is correct precisely because it names a locale the page
// does not. Every other mention of a locale tag in the script is a bug.
test("the only locale tag in the landing script is the kg/lb picker", async () => {
    const script = await theScript();
    const offenders = script
        .split("\n")
        .filter((line) => /\ben-US\b/.test(line))
        .filter((line) => !line.includes("navigator.language"));
    expect(`stray en-US lines: ${offenders.join(" | ")}`).toBe(
        "stray en-US lines: ",
    );
});

// The live line used to be replaced wholesale with "Live · since " + time,
// throwing away the one translated word on it a second after paint.
test("the live line is rebuilt from the label already on the page", async () => {
    const script = await theScript();
    expect(script).toContain("var liveLabel = liveEl ? liveEl.textContent");
    const assign = statementAt(script, "liveEl.textContent =", ";");
    expect(`live assignment: ${assign.includes("liveLabel")}`).toBe(
        "live assignment: true",
    );
    expect(`live assignment: ${/"Live/.test(assign)}`).toBe(
        "live assignment: false",
    );
});

// The aria-label used to be built as text + " calories tracked" outright.
// The English string survives only as a fallback for a missing caption node,
// so the assertion is that the caption is what is preferred.
test("the odometer announces the caption the page rendered", async () => {
    const script = await theScript();
    expect(script).toContain('querySelector(".odo-cap")');
    const stmt = statementAt(script, "el.setAttribute(", ");");
    expect(`aria-label: ${stmt.includes("capText")}`).toBe("aria-label: true");
    // English strictly after capText in the statement == English is the
    // else-branch. If it ever leads, the caption stopped being preferred.
    const caption = stmt.indexOf("capText");
    const english = stmt.indexOf("calories tracked");
    expect(
        `aria-label fallback last: ${caption !== -1 && caption < english}`,
    ).toBe("aria-label fallback last: true");
});

// The script is a hand-escaped string literal in the generator, so a bad
// edit can ship a syntax error that no typecheck and no test would see.
// new Function compiles without running.
test("the landing script parses", async () => {
    const script = await theScript();
    expect(() => new Function(script)).not.toThrow();
});

// ------------------------------------------------------- generator vs. page

// Everything above reads the script back out of the generated HTML, so the
// suite catches a script that was REVERTED and one that diverged across
// locales — but not the opposite and likelier mistake: an edit to
// LANDING_SCRIPT in scripts/gen-index.ts that was never regenerated. All ten
// files agree with each other and with every contract, and every assertion
// stays green while the shipped script is the old one. That is the
// generator-drift failure CLAUDE.md warns about on every generated page.
//
// So pin the artifact against its source, the way src/alt-pages.test.ts pins
// nav strings against src/copy/chrome.ts rather than against scraped HTML.
// The generator's write loop is guarded by `import.meta.main` so that
// importing the constant here does not regenerate the pages and repair the
// drift before it is measured.
//
// A raw substring check is enough because the formatter leaves the block alone:
// LANDING_SCRIPT is already written in the formatter's own style at the exact
// indentation the <script> tag puts it at, so `bun run format` over the
// generated HTML reproduces it byte for byte. If that ever stops being true
// the failure is loud, and the fix is to compare collapsed whitespace here
// rather than to hand-reformat the constant.
test("every landing page carries the generator's current LANDING_SCRIPT", async () => {
    const pages = await landingPages();
    expect(pages.length).toBeGreaterThan(0);
    for (const { path, html } of pages) {
        expect(`${path}: ${html.includes(LANDING_SCRIPT)}`).toBe(
            `${path}: true`,
        );
    }
});

// ---------------------------------------------------------------------
// The "Live stats" nav badge is driven from public/site.js, which every page
// loads — not from here, which ships on the landing page alone. This script
// keeps its own 5s poll (its figures are on screen and animate) and hands the
// result over through a "live-stats" event, so the landing page still makes
// one request per tick rather than two.
//
// Every way that handoff can break is silent. Drop the dispatch and the badge
// freezes at whatever site.js last saw, with no error anywhere; leave a copy
// of the painter behind here and two pollers repaint the same three spans off
// two different baselines, on the landing page only. So pin the event name
// against the listener that consumes it, and pin that this file no longer
// paints.
test("the landing script hands its figures to site.js instead of painting the badge", async () => {
    const siteJs = await Bun.file("./public/site.js").text();
    expect(LANDING_SCRIPT).toContain('new CustomEvent("live-stats"');
    expect(siteJs).toContain('doc.addEventListener("live-stats"');
    expect(LANDING_SCRIPT).not.toContain("data-live-badge");
    expect(LANDING_SCRIPT).not.toContain("setNavBadge");
});

// site.js polls /api/stats for itself on every page EXCEPT this one, and the
// marker it checks for is #facts-live — the landing page's live indicator.
// That is a generator/script contract exactly like .odo-cap above: rename or
// drop the id and the landing page silently starts polling twice, which no
// assertion elsewhere would notice.
test("#facts-live is what stops site.js polling a second time on the landing page", async () => {
    const siteJs = await Bun.file("./public/site.js").text();
    expect(siteJs).toContain('getElementById("facts-live")');
    const pages = await landingPages();
    expect(pages.length).toBeGreaterThan(0);
    for (const { path, html } of pages) {
        expect(`${path}: ${html.includes('id="facts-live"')}`).toBe(
            `${path}: true`,
        );
    }
});

// #patreon-updates starts hidden and the script only clears that attribute
// once /api/patreon-posts actually returns a post — a self-hosted deploy with
// no Patreon credentials gets [] back forever, so the block must render
// invisible by default rather than as an empty card.
test("#patreon-updates renders hidden on every landing page", async () => {
    const pages = await landingPages();
    expect(pages.length).toBeGreaterThan(0);
    for (const { path, html } of pages) {
        const m = html.match(
            /<div class="patreon-updates" id="patreon-updates"( hidden)?>/,
        );
        expect(`${path}: ${m?.[1]}`).toBe(`${path}:  hidden`);
    }
});

// /#updates is a link handed out to people. The browser looks for its target
// before the posts have loaded, and cannot scroll to a hidden element, so the
// id sits on a wrapper that is always rendered, around the hidden block.
test("#updates is a visible wrapper around the hidden posts block", async () => {
    const pages = await landingPages();
    expect(pages.length).toBeGreaterThan(0);
    for (const { path, html } of pages) {
        expect(
            `${path}: ${/<div class="lp-updates" id="updates">\s*<div class="patreon-updates" id="patreon-updates" hidden>/.test(html)}`,
        ).toBe(`${path}: true`);
    }
});

// ------------------------------------------------------------ performance
//
// A CDP trace of the production home page (mobile, 4x CPU throttle) had the
// main thread about half busy forever, and the hero's chat blank for two to
// three seconds after first paint. Each pin below is one of those causes; a
// revert of any of them is silent in every other test.

/** The body of `@keyframes name { ... }` in a stylesheet, or "". */
function keyframes(css: string, name: string): string {
    const at = css.indexOf(`@keyframes ${name} {`);
    if (at === -1) return "";
    let depth = 0;
    for (let i = css.indexOf("{", at); i < css.length; i++) {
        if (css[i] === "{") depth++;
        else if (css[i] === "}" && --depth === 0) return css.slice(at, i + 1);
    }
    return "";
}

/** Every one-line rule in LANDING_CSS whose declarations name `needle`. */
function rulesUsing(needle: string): string[] {
    return LANDING_CSS.split("\n").filter(
        (line) => line.includes("{") && line.includes(needle),
    );
}

// The hero used to set thread.textContent = "" right after the server-rendered
// conversation painted, then retype it at 24 ms a character: the most visible
// thing above the fold went blank. The first exchange (through the first
// reply) now stays exactly as rendered, and only the turns after it replay.
test("the hero keeps its server-rendered first exchange", () => {
    expect(LANDING_SCRIPT).not.toMatch(/thread\.textContent\s*=/);
    expect(LANDING_SCRIPT).toContain('getAttribute("data-kind") === "ai"');
    expect(LANDING_SCRIPT).toContain("thread.children.length > heroKeep");
    // A replay held off screen (or paused, or in a hidden tab) parks with no
    // timer, rather than waking every 200 ms for as long as the visitor stays
    // below the hero.
    expect(LANDING_SCRIPT).not.toContain("setTimeout(tick, 200)");
    expect(LANDING_SCRIPT).toContain("held = tick;");
    // The later turns are hidden from first paint only where they replay:
    // with motion, under a class the pre-paint sets only when the replay can
    // run (IntersectionObserver) and lifts at DOMContentLoaded, so a script
    // that failed or chose not to replay leaves them showing.
    expect(LANDING_JS_PREPAINT).toMatch(
        /if \("IntersectionObserver" in window\) \{\s*document\.documentElement\.classList\.add\("lp-replay"\);\s*document\.addEventListener\("DOMContentLoaded", function \(\) \{\s*document\.documentElement\.classList\.remove\("lp-replay"\);/,
    );
    const hide = LANDING_CSS.indexOf(
        'html.lp-replay #hero-thread > [data-kind="ai"] ~ :not(.lp-new)',
    );
    const media = LANDING_CSS.lastIndexOf(
        "@media (prefers-reduced-motion: no-preference)",
        hide,
    );
    expect(`hidden only with motion: ${hide !== -1 && media !== -1}`).toBe(
        "hidden only with motion: true",
    );
    expect(LANDING_CSS.slice(media, hide)).not.toContain("}");
});

// Only nodes the replay adds animate in, and that entrance is compositor work.
test("chat entrances animate opacity and transform only", async () => {
    const css = await Bun.file("./public/styles.css").text();
    const msg = keyframes(css, "nm-msg");
    expect(msg).not.toBe("");
    expect(msg).not.toContain("filter");
    expect(msg).not.toContain("blur");
    const props = [...msg.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]);
    expect([...new Set(props)].sort()).toEqual(["opacity", "transform"]);
    expect(rulesUsing("nm-msg")).toEqual([
        "html.js .lp-thread > .lp-new { animation: nm-msg .7s var(--ease-out) both; }",
    ]);
});

// The map's halos pulsed scale and opacity on 74 circles inside the SVG that
// also held ~1,300 land dots, repainting the whole map every frame, forever;
// the refresh ring animated stroke-dashoffset and was rebuilt every poll.
// Both now run only under .is-on (set while on screen), on compositor-only
// properties.
test("the map and ring animate only while on screen, and cheaply", async () => {
    const css = await Bun.file("./public/styles.css").text();
    for (const name of ["nm-tzpulse", "nm-ring-r", "nm-ring-l"]) {
        const rules = rulesUsing(name);
        expect(`${name}: ${rules.length > 0}`).toBe(`${name}: true`);
        for (const rule of rules)
            expect(`${name}: ${rule.split("{")[0]!.includes(".is-on")}`).toBe(
                `${name}: true`,
            );
    }
    expect(keyframes(css, "nm-tzpulse")).not.toContain("transform");
    for (const name of ["nm-ring-r", "nm-ring-l"]) {
        const k = keyframes(css, name);
        expect(k).toContain("transform");
        expect(k).not.toContain("stroke");
    }
    expect(css).not.toContain("@keyframes nm-ring {");
    expect(LANDING_CSS).not.toContain("stroke-dashoffset");
    expect(LANDING_SCRIPT).toContain('classList.toggle("is-on"');
    expect(LANDING_SCRIPT).not.toContain("ringEl.cloneNode");
    // One <path> for the land, not a circle per dot.
    expect(LANDING_SCRIPT).toContain('createElementNS(SVGNS, "path")');
    expect(LANDING_SCRIPT).not.toContain('c.setAttribute("class", "lp-land")');
    // No infinite animation anywhere on the landing page outside .is-on.
    const infinite = LANDING_CSS.split("\n").filter(
        (l) =>
            /animation:[^;]*infinite/.test(l) &&
            !l.split("{")[0]!.includes(".is-on"),
    );
    expect(infinite.filter((l) => !l.includes(".lp-typing span"))).toEqual([]);
});

// The ring markup is HTML now; the old SVG circle is what the keyframes above
// no longer know how to animate.
test("every landing page renders the HTML refresh ring", async () => {
    for (const { path, html } of await landingPages()) {
        expect(
            `${path}: ${html.includes('<span class="lp-ring" id="stats-ring"')}`,
        ).toBe(`${path}: true`);
        expect(`${path}: ${html.includes('<circle id="stats-ring"')}`).toBe(
            `${path}: false`,
        );
    }
});

// Placing the examples ring reads layout. It used to run (with a strip
// scroll) straight from the script while the 800 KB page was still parsing.
test("the examples ring is not placed during load", () => {
    expect(LANDING_SCRIPT).not.toContain("showExample(0");
    expect(LANDING_SCRIPT).toContain('rootMargin: "200px 0px"');
    expect(LANDING_SCRIPT).toMatch(
        /ringFrame = requestAnimationFrame\(function \(\) \{[\s\S]*?var x = tab\.offsetLeft;/,
    );
});

// html.js rules on the landing page (one example panel, the tab bar, the
// hero replay) waited for the deferred site.js and reflowed the page late.
// The class is now set inline before paint, on the landing pages only: in
// the shared pre-paint it would hide /tools' [data-reveal] content until
// site.js ran.
test("the landing page sets html.js inline before paint, and only there", async () => {
    const add = 'document.documentElement.classList.add("js")';
    expect(LANDING_JS_PREPAINT).toContain(add);
    expect(LANDING_JS_PREPAINT).not.toContain("facts-live");
    expect(THEME_PREPAINT).not.toContain(add);
    const pages = await landingPages();
    expect(pages.length).toBeGreaterThan(0);
    for (const { path, html } of pages) {
        const at = html.indexOf(add);
        const main = html.indexOf('<main id="main">');
        expect(`${path}: ${at !== -1 && at < main}`).toBe(`${path}: true`);
    }
});

// The examples' widget cards (13 shadow roots, ~470 KB) made up most of the
// landing page. All but the first slide's now ship apart, as
// public/examples/{locale}.json, fetched when #try nears the screen or a tab
// is used (scripts/gen-index.ts, EXAMPLE_CARDS_DIR).
test("every landing page defers its later example cards to its own versioned file", async () => {
    const pages = await landingPages();
    expect(pages.length).toBeGreaterThan(0);
    for (const { locale, path, html } of pages) {
        const url = html.match(
            /id="try-carousel"[^>]*\sdata-cards="([^"]*)"/,
        )?.[1];
        expect(url, `${path}: data-cards`).toMatch(
            new RegExp(`^/examples/${locale}\\.json\\?v=[0-9a-f]{10}$`),
        );
        const file = `./public/examples/${locale}.json`;
        const bytes = await Bun.file(file).bytes();
        expect(url!.split("?v=")[1], `${file}: hash`).toBe(assetHash(bytes));
        const cards = JSON.parse(new TextDecoder().decode(bytes)) as string[];
        const slots = [
            ...html.matchAll(
                /<div class="lp-card-slot" data-card="(\d+)"><\/div>/g,
            ),
        ].map((m) => Number(m[1]));
        expect(slots, `${path}: one empty slot per deferred card`).toEqual(
            cards.map((_, i) => i),
        );
        for (const card of cards) {
            expect(
                card.startsWith(
                    '<div class="nmw"><template shadowrootmode="open"',
                ),
            ).toBe(true);
        }
        // The first slide keeps its card in the page: it is what #try shows
        // on arrival, and what a browser without JS gets.
        const panels = html.split(/<div class="lp-ex-panel/).slice(1);
        expect(panels.length).toBeGreaterThan(1);
        expect(panels[0]!).toContain("<template shadowrootmode");
        for (const p of panels.slice(1))
            expect(p).not.toContain("<template shadowrootmode");
    }
});

test("deferred example cards load lazily and attach their shadow roots", () => {
    // Started by the #try observer or a tab, never straight from load.
    expect(LANDING_SCRIPT).toContain('rootMargin: "150% 0px"');
    expect(
        LANDING_SCRIPT.match(
            /function showExample\(i, focus\) \{[\s\S]*?\n {4}\}/,
        )?.[0],
    ).toContain("loadCards();");
    // innerHTML leaves a declarative shadow root as an inert <template>.
    expect(LANDING_SCRIPT).toContain("slot.setHTMLUnsafe(html)");
    expect(LANDING_SCRIPT).toContain("host.attachShadow(");
    // An empty slot takes no room in the thread.
    expect(LANDING_CSS).toContain(".lp-card-slot:empty { display: none; }");
});

test("no landing page loads anything from YouTube before the click", async () => {
    for (const locale of SITE_LOCALES) {
        const html = await Bun.file(
            `${import.meta.dir}/../public/${locale === "en" ? "" : `${locale}/`}index.html`,
        ).text();
        expect(html).toContain('<img src="/demo-poster.webp"');
        expect(html).toContain(
            'data-embed="https://www.youtube-nocookie.com/embed/',
        );
        expect(html).not.toMatch(/<(?:iframe|img|script|link)\b[^>]*youtu/i);
    }
    expect(LANDING_SCRIPT).toContain(
        'frame.referrerPolicy = "strict-origin-when-cross-origin"',
    );
});
