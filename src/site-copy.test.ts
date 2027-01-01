import { DASHBOARD } from "./copy/dashboard.js";
import { translationOverlays } from "./copy/translations.js";
import { test, expect } from "bun:test";
import { INDEX } from "./copy/index.js";
import {
    CATEGORIES,
    TOOLS,
    TOOLS_COPY,
    TROUBLESHOOTING_IDS,
    type ToolsDoc,
    type TroubleshootingId,
} from "./copy/tools.js";
import { chromeFor } from "./copy/chrome.js";
import { altUiFor } from "./copy/alt-ui.js";
import { ALTERNATIVES_COPY } from "./copy/alternatives.js";
import {
    PRIVACY,
    TERMS,
    type LegalBlock,
    type LegalDoc,
} from "./copy/legal.js";
import { LOGIN } from "./copy/login.js";
import { HEALTH_SYNC_COPY } from "./copy/health-sync.js";
import { APPLE_HEALTH, type AppleHealthDoc } from "./copy/apple-health.js";
import {
    HEALTH_ACTIVITY_SHORTCUT_NAME,
    HEALTH_ACTIVITY_SHORTCUT_URL,
} from "./health-activity-sync.js";
import {
    HEALTH_SYNC_CLOSE_HOUR,
    HEALTH_SYNC_CONNECT_TTL_MINUTES,
    HEALTH_SYNC_LINK_IDLE_DAYS,
    HEALTH_SYNC_LINK_MAX_DAYS,
    HEALTH_SYNC_MAX_BACKFILL_DAYS,
    HEALTH_SYNC_RETENTION_DAYS,
    HEALTH_SYNC_SHORTCUT_NAME,
    HEALTH_SYNC_SHORTCUT_URL,
    HEALTH_SYNC_WINDOW_DAYS,
} from "./health-sync.js";
import { SITE_LOCALES, pathFor, type SiteLocale } from "./routes.js";
import { WRAPPED } from "./copy/wrapped.js";
import { PARTNER } from "./copy/partner.js";
import { esc } from "../scripts/site-partials.js";

// The public pages are the only place the product describes ITSELF, and they
// are the surface that goes stale first: a nutrient ships across the server,
// the widgets, the importer and the tool descriptions, and the landing page
// keeps listing the old set. Caffeine did exactly that — README.md,
// public/llms.txt and public/tools.html named it while public/index.html and
// the generated comparison pages still enumerated the tracked set without it,
// so a visitor read "caffeine is not tracked" while their assistant was told
// it was. These tests pin the enumerations, not the prose around them.

const normalize = (s: string) =>
    s
        .replace(/\s+/g, " ")
        .replace(/&#39;|&rsquo;/g, "'")
        // Last, so a double-escaped "&amp;#39;" stays visible as a mismatch.
        .replace(/&amp;/g, "&")
        .trim();

const index = await Bun.file("./public/index.html").text();

// The FAQ answer exists twice: once as JSON-LD, which is what Google indexes
// and may surface as a rich result, and once as the visible <details> a human
// reads. Two copies of one sentence is a drift generator — this is the guard.
function trackAnswers() {
    const jsonLd = index.match(
        /"name": "What can I track\?",\s*"acceptedAnswer": \{\s*"@type": "Answer",\s*"text": "([^"]+)"/,
    )?.[1];
    const visible = index.match(
        /<summary>What can I track\?<\/summary>\s*<p>([\s\S]*?)<\/p>/,
    )?.[1];
    return { jsonLd, visible };
}

test("the landing page's two 'What can I track?' answers say the same thing", () => {
    const { jsonLd, visible } = trackAnswers();
    expect(jsonLd).toBeTruthy();
    expect(visible).toBeTruthy();
    expect(normalize(visible!)).toBe(normalize(jsonLd!));
});

test("both name caffeine, and name it in milligrams", () => {
    const { jsonLd, visible } = trackAnswers();
    for (const answer of [jsonLd!, visible!]) {
        const t = normalize(answer);
        expect(t).toContain("Caffeine");
        expect(t).toContain("milligrams");
    }
});

// The two feature cards that enumerate what is logged and what limits can be
// set. The barcode card is deliberately excluded: Open Food Facts' caffeine
// path is out of scope, so lookup_barcode still leaves caffeine null and the
// card must keep saying so by omission.
test("the landing page's feature cards list caffeine where they list nutrients", () => {
    const cards = [
        ...index.matchAll(/<h3>([^<]+)<\/h3>\s*<p>([\s\S]*?)<\/p>/g),
    ];
    const byTitle = new Map(
        cards.map((m) => [normalize(m[1]!), normalize(m[2]!)]),
    );

    const meals = byTitle.get("Meals in plain language");
    expect(meals).toBeTruthy();
    expect(meals).toContain("caffeine");

    const goals = byTitle.get("Goals & progress");
    expect(goals).toBeTruthy();
    expect(goals).toContain("caffeine");

    // And the one that must NOT claim it.
    const barcode = byTitle.get("Scan a barcode");
    expect(barcode).toBeTruthy();
    expect(barcode).not.toContain("caffeine");
});

// Added sugar shipped the same way caffeine did: same guard, so the landing
// page's enumerations can't keep listing the old set. Unlike caffeine, the
// barcode card names it too — Open Food Facts carries an added-sugar figure
// where the label has one.
test("the landing page names added sugar wherever it lists nutrients", () => {
    const cards = [
        ...index.matchAll(/<h3>([^<]+)<\/h3>\s*<p>([\s\S]*?)<\/p>/g),
    ];
    const byTitle = new Map(
        cards.map((m) => [normalize(m[1]!), normalize(m[2]!)]),
    );
    for (const title of [
        "Meals in plain language",
        "Scan a barcode",
        "Goals & progress",
    ]) {
        expect(byTitle.get(title)).toContain("added sugar");
    }
    const { jsonLd, visible } = trackAnswers();
    for (const answer of [jsonLd!, visible!]) {
        expect(normalize(answer)).toContain("added sugar");
    }
});

// The comparison pages are generated. Editing the HTML directly is silently
// undone by the next `bun run scripts/gen-alternatives.ts`, so the copy has to
// be right in the source data AND regenerated — this asserts both halves
// landed. The shared template prose (feature grid, comparison column) lives
// in src/copy/alt-ui.ts, not the generator itself — see that file's doc
// comment for why it was split out.
const altUi = await Bun.file("./src/copy/alt-ui.ts").text();

test("the comparison-page copy names caffeine in the tracked set", () => {
    expect(altUi).toContain("caffeine");
    // The shared right-hand column and the shared feature card, which every
    // page carries verbatim.
    expect(altUi).toContain(
        "USDA values for generic foods, estimates otherwise, each number tagged with its source",
    );
});

test("the comparison-page copy has no 'no database search' claim left", () => {
    expect(altUi).not.toMatch(/No database search/i);
});

test("every generated comparison page is in step with it", async () => {
    const files = [
        "cronometer",
        "myfitnesspal",
        "lose-it",
        "macrofactor",
        "yazio",
        "lifesum",
    ];
    for (const slug of files) {
        const html = await Bun.file(
            `./public/alternatives/${slug}.html`,
        ).text();
        expect(html.toLowerCase(), `${slug}.html omits caffeine`).toContain(
            "caffeine",
        );
    }
});

// Cronometer is the one export in the list that actually ships a
// "Caffeine (mg)" column, which the importer's ALIASES table auto-maps — so
// its page is the one that would be actively wrong, not merely incomplete,
// if it kept telling switchers their caffeine history stays behind.
test("the Cronometer page says its caffeine column crosses over", async () => {
    const html = normalize(
        await Bun.file("./public/alternatives/cronometer.html").text(),
    );
    expect(html).toContain("Caffeine (mg) column");
    // And the 1000x guard is explained rather than left as a blank row.
    expect(html).toContain("headed in grams is left unmapped");
    // The out-of-scope claim is still not made anywhere on the page.
    expect(html).not.toContain("caffeine from Open Food Facts");
});

// Cronometer has an official (read-only) MCP server and MyFitnessPal an
// official ChatGPT app, so the shared "no official MCP server" template is
// wrong for the first and incomplete for the second. A locale missing the
// override would quietly fall back to English.
test("Cronometer and MyFitnessPal pages describe their official AI offering in every locale", async () => {
    const en = ALTERNATIVES_COPY.en!;
    for (const locale of SITE_LOCALES) {
        const copy = ALTERNATIVES_COPY[locale]!;
        const ui = altUiFor(locale);
        const dir = locale === "en" ? "./public" : `./public/${locale}`;
        for (const [slug, file, name] of [
            ["cronometer-mcp", "cronometer", "Cronometer"],
            ["myfitnesspal-mcp", "myfitnesspal", "MyFitnessPal"],
        ] as const) {
            const status = copy[slug].mcpStatus!;
            for (const [key, value] of Object.entries(en[slug].mcpStatus!)) {
                const own = status[key as keyof typeof status];
                expect(own, `${locale} ${slug} ${key}`).toBeTruthy();
                if (locale !== "en") {
                    expect(own, `${locale} ${slug} ${key}`).not.toBe(value);
                }
            }
            const html = await Bun.file(
                `${dir}/alternatives/${file}.html`,
            ).text();
            expect(html).toContain(status.answerBodyHtml!);
            expect(html).not.toContain(
                ui.app.answerBodyHtml.replaceAll("{app}", name),
            );
        }
        const cronometer = await Bun.file(
            `${dir}/alternatives/cronometer.html`,
        ).text();
        expect(cronometer).not.toContain(
            ui.app.answerTitle.replaceAll("{app}", "Cronometer"),
        );
    }
});

// What `export_all_data` puts in the ZIP. Every page now makes some version of
// an "everything" claim — the landing page's export card, its trust badge,
// llms.txt, the tool card, and the switching-cost card on all six comparison
// pages — and "everything" is only true relative to this list. Add a table to
// the schema, leave the archive as it is, and each of those claims turns false
// with nothing to catch it, which is the caffeine failure again in a different
// costume. So the copy is pinned to the file names, not to the adjectives.
const ARCHIVE_FILES = [
    "meals.csv",
    "meal_items.csv",
    "saved_meals.csv",
    "saved_meal_items.csv",
    "planned_meals.csv",
    "planned_meal_items.csv",
    "water.csv",
    "active_calories.csv",
    "sleep.csv",
    "weight.csv",
    "body_measurements.csv",
    "goals.csv",
    "goals_history.csv",
    "profile.csv",
    "account.csv",
    "telemetry.csv",
    "connections.csv",
    "personal_api_keys.csv",
    "health_sync.csv",
    "partner.csv",
    "README.txt",
];
// The tables behind those CSVs, as the prose names them.
const ARCHIVE_TABLES = [
    "meals",
    "saved meals",
    "water",
    "weight",
    "body measurements",
    "sleep",
    "goals",
    "profile",
];

// The list above is a mirror, and mirrors drift. src/export.ts owns the real
// archive, so whenever it names its members, the two must agree exactly — a
// seventh file added there, or one dropped, fails here before the pages can go
// quietly stale. (It is matched against the source text rather than imported:
// src/export.ts reaches for Supabase credentials at call time, and a copy
// guard should not need them.)
test("the pinned archive list matches what src/export.ts actually writes", async () => {
    const exportSrc = await Bun.file("./src/export.ts").text();
    const named = [
        ...new Set(
            [...exportSrc.matchAll(/["'`]([A-Za-z0-9_.-]+\.(?:csv|txt))["'`]/g)]
                .map((m) => m[1]!)
                // Only bare file names are archive members; anything with a
                // path in front of it is a storage key, not a ZIP entry.
                .filter((name) => !name.includes("/")),
        ),
    ].sort();
    // A scrape that finds nothing is the failure mode this guard is most
    // likely to die of — rename a constant, change how the names are written,
    // and an empty set would quietly agree with everything. Demand a non-empty
    // match, so a broken regex fails loudly instead of passing vacuously.
    expect(
        named.length,
        "scraped no archive file names out of src/export.ts — this guard's regex has gone stale, not the copy",
    ).toBeGreaterThan(0);
    expect(
        named,
        "src/export.ts and this test's ARCHIVE_FILES disagree — whatever the archive gained or lost has to reach the public copy too",
    ).toEqual([...ARCHIVE_FILES].sort());
});

test("the landing page's export card names every table in the archive", () => {
    const cards = [
        ...index.matchAll(/<h3>([^<]+)<\/h3>\s*<p>([\s\S]*?)<\/p>/g),
    ];
    const card = new Map(
        cards.map((m) => [normalize(m[1]!), normalize(m[2]!)]),
    ).get("Export & own your data");
    expect(card).toBeTruthy();
    for (const table of ARCHIVE_TABLES) {
        expect(card, `export card omits ${table}`).toContain(table);
    }
    // And the half of the claim that is easy to over-promise: the ZIP comes
    // out, but only meals go back in.
    expect(card).toContain("only part that can be imported back in");
});

test("tools.html documents export_all_data and what is in the ZIP", async () => {
    const tools = await Bun.file("./public/tools.html").text();
    // The formatter wraps the tag when the name is long enough, so match the pair
    // loosely rather than pinning today's line breaks.
    expect(tools).toMatch(
        /<code class="tool-name"\s*>\s*export_all_data\s*<\/code\s*>/,
    );
    expect(tools).toContain('id="export_all_data"');
    const normalized = normalize(tools);
    for (const file of ARCHIVE_FILES) {
        expect(normalized, `tools.html omits ${file}`).toContain(file);
    }
    // The tool count in the title, the meta/OG descriptions and the count pill
    // is the number of cards below it, and a card added without touching those
    // five places is the classic way this page goes wrong.
    // Counted on the normalized text: the formatter wraps the opening tag once the
    // attributes get long, so the raw file spells this two different ways.
    const cardCount = [...normalized.matchAll(/<article class="tool-card"/g)]
        .length;
    for (const claim of [...normalized.matchAll(/(?:all|All) (\d+) [Tt]ools/g)])
        expect(
            Number(claim[1]),
            `"${claim[0]}" disagrees with the ${cardCount} tool cards on the page`,
        ).toBe(cardCount);
    expect(normalized).toContain(`<b>${cardCount} tools</b>`);
    // export_meals was removed, not kept beside the archive; a lingering card
    // documents a tool the server will not answer to.
    expect(normalized).not.toContain("export_meals");
});

test("llms.txt names the export tool and the archive members", async () => {
    const llms = await Bun.file("./public/llms.txt").text();
    expect(llms).toContain("export_all_data");
    // The meals-only tool was removed rather than kept alongside the archive.
    // An LLM reading a stale mention would hand the user a tool name the
    // server no longer answers to.
    expect(llms).not.toContain("export_meals");
    for (const file of ARCHIVE_FILES) {
        expect(llms, `llms.txt omits ${file}`).toContain(file);
    }
    // Water, weight, body measurements, sleep, goals and profile leave but do not return, and an LLM
    // reading this file is exactly who would otherwise promise a round trip.
    expect(llms).toContain("export-only");
});

// The strongest switching-cost line on the comparison pages is that all of the
// data comes back out, so it has to enumerate what "all" means — in the
// source copy, and in the six pages that were regenerated from it.
test("the comparison-page card names every table it promises back", async () => {
    for (const table of ARCHIVE_TABLES) {
        expect(altUi, `alt-ui.ts omits ${table}`).toContain(table);
    }
    expect(altUi).toContain("Take everything back out whenever you want");

    for (const slug of [
        "cronometer",
        "myfitnesspal",
        "lose-it",
        "macrofactor",
        "yazio",
        "lifesum",
    ]) {
        const html = normalize(
            await Bun.file(`./public/alternatives/${slug}.html`).text(),
        );
        expect(
            html,
            `${slug}.html was not regenerated from alt-ui.ts`,
        ).toContain(
            "one ZIP with your meals, saved meals, water, weight, body measurements, sleep, goals and profile",
        );
    }
});

// The kg / lb toggle in the landing page's live-stats panel. Its visible text
// is the bare symbol — hardcoded in scripts/gen-index.ts, never localized —
// while the accessible name is the spelled-out unit, so WCAG 2.5.3 Label in
// Name only holds while the name CONTAINS the symbol: a voice-control user
// saying "click lb" is otherwise addressing a control named "Pounds", and
// nothing happens. de/nl/fr paired word and symbol first, for the unrelated
// reason that their word for "pound" is 500 g (see src/copy/index.de.ts);
// these two tests are what make the pairing the rule for every locale rather
// than a coincidence in three, including a locale added later.
test("every locale's unit-toggle accessible name contains its symbol", () => {
    const locales = Object.keys(INDEX) as SiteLocale[];
    // Guard the guard: an empty INDEX would make the loop vacuously pass.
    expect(locales).toContain("en");
    for (const locale of locales) {
        const stats = INDEX[locale]!.stats;
        expect(
            stats.unitKgLabel,
            `${locale}: unitKgLabel must contain the visible "kg"`,
        ).toContain("kg");
        expect(
            stats.unitLbLabel,
            `${locale}: unitLbLabel must contain the visible "lb"`,
        ).toContain("lb");
    }
});

// And the same thing one step later, on the rendered page: the pairing only
// reaches a user if the generator was re-run, and this reads the visible text
// out of the same markup as the name instead of trusting the copy file. The
// buttons show "Metric" / "Imperial" (translated); their accessible names
// must START with that visible word (WCAG 2.5.3 Label in Name — speech users
// say what they see) and still carry the unit symbol the toggle switches to.
test("each unit button's aria-label starts with its visible text and names its unit", async () => {
    for (const locale of Object.keys(INDEX) as SiteLocale[]) {
        // gen-index.ts writes exactly one page per INDEX entry, so a missing
        // file here is a page that was never regenerated.
        const path =
            locale === "en"
                ? "./public/index.html"
                : `./public/${locale}/index.html`;
        const html = await Bun.file(path).text();
        const buttons = [
            ...html.matchAll(
                /<button\b([^>]*\bdata-unit="(kg|lb)"[^>]*)>([\s\S]*?)<\/button>/g,
            ),
        ];
        expect(
            buttons.map((m) => m[2]),
            `${path}: the kg and lb buttons`,
        ).toEqual(["kg", "lb"]);
        for (const [, attrs, unit, body] of buttons) {
            const name = /aria-label="([^"]*)"/.exec(attrs!)?.[1];
            const visible = body!.trim();
            expect(
                visible,
                `${path}: the ${unit} button has no visible text`,
            ).toBeTruthy();
            expect(
                name,
                `${path}: the ${unit} button has no aria-label`,
            ).toBeTruthy();
            expect(
                name!.startsWith(visible),
                `${path}: aria-label "${name}" does not start with the visible "${visible}" (WCAG 2.5.3 Label in Name)`,
            ).toBe(true);
            expect(
                name!,
                `${path}: aria-label "${name}" does not name the unit "${unit}"`,
            ).toContain(unit!);
        }
    }
});

// The landing page has a section about the signed-in web dashboard
// (#dashboard, right after the examples). It must exist in every locale's
// copy (translated, not English left in place) and reach the regenerated
// page; its links must go to that locale's own /dashboard (a copied English
// href would sign a German visitor into the English shell); and its FAQ
// entry and featureList item must reach the structured data search engines
// read, since that is what the section is for.
test("the landing page's dashboard section is translated, linked per locale and in the structured data", async () => {
    const en = INDEX.en!.dashboard;
    const flat = (d: typeof en): Record<string, string> => ({
        title: d.title,
        lead: d.lead,
        button: d.button,
        note: d.note,
        faqQuestion: d.faq.question,
        faqAnswer: d.faq.visibleHtml,
        featureListItem: d.featureListItem,
        keywords: d.keywords,
        ...Object.fromEntries(
            d.cards.flatMap((c, i) => [
                [`card${i}.title`, c.title],
                [`card${i}.body`, c.body],
            ]),
        ),
    });
    const enFlat = flat(en);
    for (const locale of SITE_LOCALES) {
        const doc = INDEX[locale];
        expect(doc, `INDEX has no ${locale} entry`).toBeTruthy();
        const d = doc!.dashboard;
        const f = flat(d);
        for (const [key, value] of Object.entries(f)) {
            expect(
                value.trim(),
                `${locale}: dashboard.${key} is empty`,
            ).toBeTruthy();
            // "Trends" is the same word in English, German and Dutch.
            if (locale !== "en" && !/^card\d\.title$/.test(key))
                expect(
                    value,
                    `${locale}: dashboard.${key} is still the English text`,
                ).not.toBe(enFlat[key]);
        }
        expect(
            d.faq.visibleHtml,
            `${locale}: the dashboard FAQ answer must link with the data-link marker`,
        ).toContain('href="/dashboard" data-link="dashboard"');

        const path =
            locale === "en"
                ? "./public/index.html"
                : `./public/${locale}/index.html`;
        const html = await Bun.file(path).text();
        const section =
            /<section class="nm-section lp-sec lp-dash" id="dashboard">([\s\S]*?)<\/section>/.exec(
                html,
            )?.[1];
        expect(
            section,
            `${path}: no #dashboard section (re-run scripts/gen-index.ts)`,
        ).toBeTruthy();
        const tryAt = html.indexOf('id="try"');
        const dashAt = html.indexOf('id="dashboard"');
        const statsAt = html.indexOf('id="stats"');
        expect(
            tryAt >= 0 && dashAt > tryAt && dashAt < statsAt,
            `${path}: #dashboard must follow the examples, before the stats`,
        ).toBe(true);
        const hrefs = [...section!.matchAll(/href="([^"]*)"/g)].map(
            (m) => m[1],
        );
        expect(hrefs, `${path}: the section's links`).toEqual([
            pathFor(locale, "/dashboard"),
        ]);
        for (const text of [
            d.title,
            d.lead,
            d.button,
            d.note,
            ...d.cards.flatMap((c) => [c.title, c.body]),
        ])
            expect(
                normalize(section!),
                `${path}: dashboard copy missing from the section`,
            ).toContain(normalize(esc(text)));

        // The FAQ answer links to the locale's dashboard on the page…
        const faqList =
            /<div class="nm-card lp-faq-list">([\s\S]*?)<\/section>/.exec(
                html,
            )?.[1] ?? "";
        expect(faqList, `${path}: dashboard FAQ question`).toContain(
            esc(d.faq.question),
        );
        expect(faqList, `${path}: dashboard FAQ link`).toContain(
            `class="nm-link" href="${pathFor(locale, "/dashboard")}"`,
        );
        // …and reaches the FAQPage and SoftwareApplication JSON-LD.
        const blocks = [
            ...html.matchAll(
                /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g,
            ),
        ].map((m) => JSON.parse(m[1]!));
        const faq = blocks.find((b) => b["@type"] === "FAQPage");
        expect(
            faq?.mainEntity?.some(
                (q: { name: string }) => q.name === d.faq.question,
            ),
            `${path}: dashboard question missing from FAQPage JSON-LD`,
        ).toBe(true);
        const app = blocks.find((b) => b["@type"] === "SoftwareApplication");
        expect(app?.featureList, `${path}: featureList`).toContain(
            d.featureListItem,
        );
        expect(html, `${path}: meta keywords`).toContain(esc(d.keywords));
    }
});

// Layout itself needs a browser, so what is pinned here is the structure the
// fix rests on. The calorie odometer is one reel per digit: it cannot shrink
// and cannot break mid-number, so when the live delta tag shared its row the
// digits ran out past the panel's right edge at 390px (#129). In the current
// design the tag sits in the tile's top row beside the icon, never in the
// figure's row, and that top row wraps; the tile itself may shrink below its
// content (min-width: 0) so the stats grid never forces a horizontal scroll.
test("the live stats delta tag never shares the odometer's row", async () => {
    const html = await Bun.file("./public/index.html").text();
    const style = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)]
        .map((m) => m[1])
        .join("\n");
    const block = (sel: string) => {
        const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const found = [
            ...style.matchAll(
                new RegExp(`(?:^|[}\\s])${esc}\\s*\\{([^}]*)\\}`, "g"),
            ),
        ];
        expect(found.length, `expected one \`${sel} {\` block`).toBe(1);
        return found[0]![1]!;
    };
    // Anchored on the semicolon so `wrap-reverse` does not read as wrap.
    expect(block(".lp-tile-top")).toMatch(/flex-wrap:\s*wrap;/);
    expect(block(".lp-tile")).toMatch(/min-width:\s*0;/);
    const tops = [
        ...html.matchAll(/<div class="lp-tile-top">([\s\S]*?)<\/div>/g),
    ];
    expect(tops.length).toBeGreaterThan(0);
    for (const t of tops) expect(t[1]).toContain('class="lp-delta"');
    const figs = [...html.matchAll(/<b class="lp-fig">([\s\S]*?)<\/b>/g)];
    expect(figs.length).toBe(tops.length);
    for (const f of figs) expect(f[1]).not.toContain("lp-delta");
});

// The hero's /wrapped sticker: two copies (desktop on the chat demo, phone
// above the h1), shown only while a landing-only pre-paint script has put
// html.yr-season (Dec 1 - Jan 15, the visitor's local date). The script is
// evaluated here under fake dates, from the page itself, so what ships is
// what is pinned.
test("every landing page carries the /wrapped sticker and its season script", async () => {
    const runSeason = (js: string, y: number, mo: number, day: number) => {
        const added: string[] = [];
        const FakeDate = function () {
            return new Date(y, mo, day, 12);
        } as unknown as DateConstructor;
        const document = {
            documentElement: {
                classList: { add: (c: string) => added.push(c) },
            },
        };
        new Function("Date", "document", js)(FakeDate, document);
        return added;
    };
    for (const locale of SITE_LOCALES) {
        const path =
            locale === "en"
                ? "./public/index.html"
                : `./public/${locale}/index.html`;
        const html = await Bun.file(path).text();
        const href = pathFor(locale, "/wrapped");
        for (const v of ["d", "m"]) {
            const links = [
                ...html.matchAll(
                    new RegExp(
                        `<a class="([^"]*\\blp-yr-${v}\\b[^"]*)"[^>]*>`,
                        "g",
                    ),
                ),
            ];
            expect(links.length, `${path}: lp-yr-${v} links`).toBe(1);
            expect(links[0]![0], `${path}: lp-yr-${v} href`).toContain(
                `href="${href}"`,
            );
            for (const cls of links[0]![1]!.split(/\s+/))
                expect(
                    /promo|offer|banner|sponsor|(^|-)ads?(-|$)/i.test(cls),
                    `${path}: ad-like sticker class ${cls}`,
                ).toBe(false);
        }
        const doc = INDEX[locale]!;
        expect(html).toContain(esc(doc.wrappedSticker.label));
        expect(html).toContain(esc(doc.wrappedSticker.sub));
        const scripts = [
            ...html.matchAll(/<script>([\s\S]*?)<\/script>/g),
        ].filter((m) => m[1]!.includes("yr-season"));
        expect(scripts.length, `${path}: one season script`).toBe(1);
        const js = scripts[0]![1]!;
        expect(js).not.toContain('getElementById("facts-live")');
        // Before <nav>, so it runs before the hero paints.
        expect(scripts[0]!.index!).toBeLessThan(html.indexOf("<nav"));
        expect(runSeason(js, 2026, 11, 1)).toEqual(["yr-season"]);
        expect(runSeason(js, 2026, 11, 31)).toEqual(["yr-season"]);
        expect(runSeason(js, 2027, 0, 1)).toEqual(["yr-season"]);
        expect(runSeason(js, 2027, 0, 15)).toEqual(["yr-season"]);
        expect(runSeason(js, 2027, 0, 16)).toEqual([]);
        expect(runSeason(js, 2026, 10, 30)).toEqual([]);
        expect(runSeason(js, 2026, 6, 15)).toEqual([]);
    }
    // Hidden by default; only html.yr-season shows one copy per breakpoint.
    const style = [...index.matchAll(/<style>([\s\S]*?)<\/style>/g)]
        .map((m) => m[1])
        .join("\n");
    expect(style).toMatch(/\.lp-yr\s*\{\s*display:\s*none;\s*\}/);
    expect(style).toMatch(/html\.yr-season \.lp-yr-d\s*\{\s*display:\s*flex;/);
    expect(style).toMatch(
        /html\.yr-season \.lp-yr-m\s*\{\s*display:\s*inline-flex;/,
    );
});

/** The params of one tool that a locale leaves without prose. */
function missingParamProse(
    locale: string,
    tool: (typeof TOOLS)[number],
    params: Record<string, string>,
): string[] {
    const missing: string[] = [];
    for (const param of tool.params) {
        const text = params[param.name];
        const english = TOOLS_COPY.en!.tools[tool.name]!.params[param.name];
        if (typeof text !== "string") {
            missing.push(`${locale}: ${tool.name}.${param.name}`);
        } else if (english && text.trim() === "") {
            missing.push(`${locale}: ${tool.name}.${param.name} (empty)`);
        }
    }
    return missing;
}

// scripts/gen-tools.ts renders `prose.params[p.name] ?? ""`, so a param added
// to TOOLS but forgotten in one locale file renders as a bare name with no
// description — silently, since ToolProse.params is a plain Record and no
// typecheck notices a missing key. The English source leaves a few params
// deliberately blank (self-explanatory update_meal fields); everywhere English
// has prose, every locale must too, and every locale must at least carry the key.
test("every /tools param has prose in every locale", () => {
    const missing: string[] = [];
    for (const locale of SITE_LOCALES) {
        const doc = TOOLS_COPY[locale];
        if (!doc) {
            missing.push(`${locale}: no ToolsDoc`);
            continue;
        }
        for (const tool of TOOLS) {
            const prose = doc.tools[tool.name];
            if (!prose) {
                missing.push(`${locale}: ${tool.name}`);
                continue;
            }
            missing.push(...missingParamProse(locale, tool, prose.params));
        }
    }
    expect(missing).toEqual([]);
});

// The tool count is hand-typed in a dozen places — the /tools title, meta and
// OG descriptions and count pill in every locale, every locale's landing-page
// "Browse all N tools" CTA, and llms.txt — and nothing else ties them to the
// tools the server actually registers. Consolidating five settings tools into
// get_profile left stale counts behind that only a grep caught. So the set of
// names in TOOLS must equal the `server.registerTool()` names in src/mcp.ts
// (scraped from source rather than imported: building the server needs
// Supabase credentials), and every count field must name that many. The
// directory listing is still checked by hand.
test("the registered tool set and every hand-typed tool count agree", async () => {
    const parts = [await Bun.file("./src/mcp.ts").text()];
    for await (const file of new Bun.Glob("*.ts").scan({
        cwd: "./src/mcp/tools",
    })) {
        parts.push(await Bun.file(`./src/mcp/tools/${file}`).text());
    }
    const mcpSrc = parts.join("\n");
    const registered = [
        ...mcpSrc.matchAll(/server\.registerTool\(\s*"([a-z0-9_]+)"/g),
    ]
        .map((m) => m[1]!)
        .sort();
    // Guard the guard: a scrape that finds nothing would agree with an empty
    // TOOLS and pass vacuously.
    expect(
        registered.length,
        "scraped no registerTool names out of src/mcp.ts — this guard's regex has gone stale, not the copy",
    ).toBeGreaterThan(0);
    expect(
        TOOLS.map((t) => t.name).sort(),
        "TOOLS in src/copy/tools.ts and the registerTool() calls in src/mcp.ts disagree",
    ).toEqual(registered);

    const n = registered.length;
    const hasCount = (text: string) =>
        new RegExp(`(?<!\\d)${n}(?!\\d)`).test(text);
    const stale: string[] = [];
    for (const [locale, doc] of Object.entries(TOOLS_COPY)) {
        const fields: [string, string][] = [
            ["meta.title", doc!.meta.title],
            ["meta.description", doc!.meta.description],
            ["meta.ogDescription", doc!.meta.ogDescription],
            ["hero.countBold", doc!.hero.countBold],
        ];
        for (const [field, text] of fields)
            if (!hasCount(text)) stale.push(`tools.${locale}: ${field}`);
    }
    for (const [locale, doc] of Object.entries(INDEX))
        if (!hasCount(doc!.onboarding.toolsCta.body))
            stale.push(`index.${locale}: onboarding.toolsCta.body`);
    expect(stale, `these do not name ${n} tools`).toEqual([]);

    const llms = await Bun.file("./public/llms.txt").text();
    expect(llms).toContain(`all ${n} MCP tools`);
});

// get_trends ranks best/worst day by calories only (computeTrends in
// src/insights.ts); the /tools copy once promised extremes for "each macro".
// Only English is asserted: the 8 locale lines were rewritten in the same
// change and are checked by diff review, since a per-language phrase list
// would pin wording rather than the claim.
test("the /tools get_trends copy does not promise per-macro extremes", () => {
    const prose = TOOLS_COPY.en!.tools.get_trends!.description;
    expect(prose).not.toContain("each macro");
    expect(prose).toContain("by calories");
});

// The privacy policy's "Website analytics" bullet tells a visitor how to
// withdraw consent, by the name of the footer button that does it. That name
// lives in chrome.<locale>.ts and the bullet in legal.<locale>.ts, so a rename
// on either side leaves the policy pointing at a button that no longer exists
// — in that language only. Asserted on the source data, not the generated
// page, so it holds before a regeneration.
const blockText = (b: LegalBlock) => (b.type === "p" ? [b.html] : b.items);

test("every locale's privacy analytics text names its own Cookie settings button", () => {
    const missing: string[] = [];
    for (const locale of SITE_LOCALES) {
        const doc = PRIVACY[locale];
        if (!doc) {
            missing.push(`${locale}: no privacy doc`);
            continue;
        }
        const analytics = doc.sections
            .flatMap((s) => s.blocks.flatMap(blockText))
            .filter((t) => t.includes("Microsoft Clarity"));
        const settings = chromeFor(locale).consent.settings;
        if (!analytics.some((t) => t.includes(settings)))
            missing.push(`${locale}: "${settings}"`);
    }
    expect(missing).toEqual([]);
});

// Before the consent banner the policy said, truthfully, that there was none
// and that GA's IP anonymization was off. Both are false now and are the kind
// of sentence a partial rewrite leaves behind in one locale.
test("no legal source still claims there is no consent banner", async () => {
    // Resolved against this file, not the cwd, and counted: a glob that
    // matches nothing would otherwise pass without checking anything.
    const stale: string[] = [];
    let scanned = 0;
    const check = (label: string, src: string) => {
        scanned++;
        if (/no consent banner/i.test(src))
            stale.push(`${label}: consent banner`);
        if (/IP anonymi/i.test(src)) stale.push(`${label}: IP anonymization`);
    };
    check(
        "copy/legal.ts",
        await Bun.file(`${import.meta.dir}/copy/legal.ts`).text(),
    );
    const glob = new Bun.Glob("copy/translations/*.json");
    for await (const path of glob.scan({
        cwd: import.meta.dir,
        absolute: true,
    })) {
        const bundle = JSON.parse(await Bun.file(path).text()) as {
            privacy?: unknown;
            terms?: unknown;
        };
        check(
            path,
            JSON.stringify({ privacy: bundle.privacy, terms: bundle.terms }),
        );
    }
    // English in legal.ts + one translation JSON per non-English locale.
    expect(scanned).toBe(SITE_LOCALES.length);
    expect(stale).toEqual([]);
});

// Translation is AI-generated per locale, so a locale can silently drop a
// paragraph of the privacy policy — and a missing paragraph is a policy that
// no longer matches the code in that language. Shape parity (sections,
// blocks per section, items per list) is the only cross-locale check.
const shape = (doc: LegalDoc) =>
    doc.sections.map((s) =>
        s.blocks.map((b) => (b.type === "p" ? "p" : `ul${b.items.length}`)),
    );
const allText = (doc: LegalDoc) =>
    doc.sections.flatMap((s) => s.blocks.flatMap(blockText)).join("\n");

test("every locale's privacy policy and terms have the English shape", () => {
    const mismatched: string[] = [];
    for (const [name, docs] of [
        ["privacy", PRIVACY],
        ["terms", TERMS],
    ] as const) {
        const en = shape(docs.en!);
        for (const locale of SITE_LOCALES) {
            const doc = docs[locale];
            if (!doc) mismatched.push(`${locale} ${name}: missing`);
            else if (JSON.stringify(shape(doc)) !== JSON.stringify(en))
                mismatched.push(`${locale} ${name}`);
        }
    }
    expect(mismatched).toEqual([]);
});

// The facts the directory review checks for: a contact, the hosting region,
// the children clause's link to the terms, and the ODbL credit for Open Food
// Facts. Language-neutral tokens, so they are asserted in every locale.
test("every locale's privacy policy names the contact, region and terms; its terms credit OFF", () => {
    const missing: string[] = [];
    for (const locale of SITE_LOCALES) {
        const privacy = allText(PRIVACY[locale]!);
        for (const token of [
            'href="mailto:anton@nutrition-mcp.com"',
            "eu-west-1",
            'data-legal-link="terms"',
            "Anton Kutishevskyi",
        ])
            if (!privacy.includes(token))
                missing.push(`${locale} privacy: ${token}`);
        const terms = allText(TERMS[locale]!);
        for (const token of [
            "https://opendatacommons.org/licenses/odbl/1-0/",
            "Open Database License (ODbL)",
            "Anton Kutishevskyi",
        ])
            if (!terms.includes(token))
                missing.push(`${locale} terms: ${token}`);
    }
    expect(missing).toEqual([]);
});

test("each dashboard translates key management and explains key retention in its privacy policy", () => {
    for (const locale of SITE_LOCALES) {
        const copy = DASHBOARD[locale].keys;
        if (locale !== "en")
            expect(translationOverlays("dashboard")[locale]?.keys).toEqual(
                copy,
            );
        expect(copy.active).toContain("{n}");
        expect(copy.confirm).toContain("{name}");
        expect(allText(PRIVACY[locale]!)).toContain("personal_api_keys.csv");
    }
});

// The web dashboard's session cookie is the one persistent first-party cookie
// the site sets for a signed-in user, so the policy must name it in every
// locale, along with the dashboard itself; the terms must say it exists.
test("every locale's privacy policy names the dashboard and its session cookie", () => {
    const missing: string[] = [];
    for (const locale of SITE_LOCALES) {
        const privacy = allText(PRIVACY[locale]!);
        for (const token of [
            "<code>__Host-nm_dash</code>",
            "nutrition-mcp.com/dashboard",
        ])
            if (!privacy.includes(token))
                missing.push(`${locale} privacy: ${token}`);
        if (!allText(TERMS[locale]!).includes("nutrition-mcp.com/dashboard"))
            missing.push(`${locale} terms: dashboard`);
    }
    expect(missing).toEqual([]);
});

// The date at the top is the policy's promise of what changed when. Pinned
// so a content change that forgets to move it shows up here: update this
// list together with every lastUpdated.
test("lastUpdated is the date of the last policy change in every locale", () => {
    const dates = Object.fromEntries(
        SITE_LOCALES.map((l) => [
            l,
            [PRIVACY[l]!.lastUpdated, TERMS[l]!.lastUpdated],
        ]),
    );
    // [privacy, terms]
    const expected: Record<SiteLocale, [string, string]> = {
        en: ["January 1, 2027", "January 1, 2027"],
        de: ["1. Januar 2027", "1. Januar 2027"],
        es: ["1 de enero de 2027", "1 de enero de 2027"],
        fr: ["1er janvier 2027", "1er janvier 2027"],
        nl: ["1 januari 2027", "1 januari 2027"],
        pl: ["1 stycznia 2027", "1 stycznia 2027"],
        it: ["1 gennaio 2027", "1 gennaio 2027"],
        uk: ["1 січня 2027 року", "1 січня 2027 року"],
        zh: ["2027年1月1日", "2027年1月1日"],
        ja: ["2027年1月1日", "2027年1月1日"],
        tr: ["1 Ocak 2027", "1 Ocak 2027"],
    };
    expect(dates).toEqual(expected);
});

// The landing page's demo video plays from YouTube's no-cookie domain once the
// visitor presses play: the policy names the domain, the terms the service.
test("every locale's privacy policy and terms name the YouTube player", () => {
    const missing: string[] = [];
    for (const locale of SITE_LOCALES) {
        if (!allText(PRIVACY[locale]!).includes("youtube-nocookie.com"))
            missing.push(`${locale} privacy`);
        if (!allText(TERMS[locale]!).includes("YouTube"))
            missing.push(`${locale} terms`);
    }
    expect(missing).toEqual([]);
});

// Fonts and icons are self-hosted (public/fonts, /icons.svg), so no page
// sends a visitor to a font or icon CDN; the policy and terms must not say
// otherwise in any locale.
test("no locale's privacy policy or terms names a font or icon CDN", () => {
    const named: string[] = [];
    for (const locale of SITE_LOCALES)
        for (const [doc, text] of [
            ["privacy", allText(PRIVACY[locale]!)],
            ["terms", allText(TERMS[locale]!)],
        ] as const)
            if (/Google Fonts|jsDelivr/.test(text))
                named.push(`${locale} ${doc}`);
    expect(named).toEqual([]);
});

// Nutrition Wrapped, the yearly recap, reads the same account as the
// dashboard: the policy (what it computes and that the picture stays in the
// browser) and the terms (that it exists) must name it in every locale.
test("every locale's privacy policy and terms name the yearly recap", () => {
    const missing: string[] = [];
    for (const locale of SITE_LOCALES) {
        if (!allText(PRIVACY[locale]!).includes("nutrition-mcp.com/wrapped"))
            missing.push(`${locale} privacy`);
        if (!allText(TERMS[locale]!).includes("nutrition-mcp.com/wrapped"))
            missing.push(`${locale} terms`);
    }
    expect(missing).toEqual([]);
});

// Brief 13: the disclosures a directory review checks for, pinned per locale
// so a translation that drops one fails here rather than in review. Each
// keyword is a phrase from that locale's own translation. `oldCarveOut` is
// the pre-brief-13 "access tokens issued earlier keep up to a year" wording,
// which stopped being true once the last of those tokens expired.
const BRIEF13: Record<
    SiteLocale,
    {
        healthConsent: string;
        regions: string;
        aggregateStats: string;
        oldCarveOut: string;
    }
> = {
    en: {
        healthConsent: "health data",
        regions: "sanctions",
        aggregateStats: "at least three",
        oldCarveOut: "up to a year",
    },
    de: {
        healthConsent: "Gesundheitsdaten",
        regions: "Sanktions- und Exportkontrollgesetze",
        aggregateStats: "mindestens drei Profile",
        oldCarveOut: "bis zu einem Jahr",
    },
    es: {
        healthConsent: "que son datos de salud",
        regions: "leyes de sanciones y de control de exportaciones",
        aggregateStats: "al menos tres perfiles",
        oldCarveOut: "de hasta un año",
    },
    fr: {
        healthConsent: "données de santé",
        regions: "sanctions et de contrôle des exportations",
        aggregateStats: "au moins trois profils",
        oldCarveOut: "jusqu'à un an",
    },
    nl: {
        healthConsent: "gezondheidsgegevens",
        regions: "sanctie- en exportcontrolewetgeving",
        aggregateStats: "minstens drie profielen",
        oldCarveOut: "tot maximaal een jaar",
    },
    pl: {
        healthConsent: "danymi dotyczącymi zdrowia",
        regions: "sankcji i kontroli eksportu",
        aggregateStats: "co najmniej trzy profile",
        oldCarveOut: "nie dłuższy niż rok",
    },
    it: {
        healthConsent: "che sono dati sanitari",
        regions: "in materia di sanzioni e di controllo delle esportazioni",
        aggregateStats: "almeno tre profili",
        oldCarveOut: "fino a un anno",
    },
    uk: {
        healthConsent: "даєш згоду на те, щоб ми зберігали",
        regions: "санкції та експортний контроль",
        aggregateStats: "щонайменше три профілі",
        oldCarveOut: "зберігає строк дії, з яким його видали",
    },
    zh: {
        healthConsent: "饮酒记录等健康数据",
        regions: "制裁和出口管制法律",
        aggregateStats: "至少三个用户",
        oldCarveOut: "保留签发时的有效期",
    },
    ja: {
        healthConsent: "健康データにあたります",
        regions: "制裁および輸出管理",
        aggregateStats: "少なくとも3つのプロフィール",
        oldCarveOut: "最長1年",
    },
    tr: {
        healthConsent: "sağlık verisidir",
        regions: "yaptırım ve ihracat kontrolü yasaları",
        aggregateStats: "en az üç profil",
        oldCarveOut: "bir yıla kadar",
    },
};

test("every locale's privacy policy names Cloudflare and its __cf_bm cookie, and drops the year-long token carve-out", () => {
    const problems: string[] = [];
    for (const locale of SITE_LOCALES) {
        const privacy = allText(PRIVACY[locale]!);
        for (const token of ["Cloudflare", "__cf_bm"])
            if (!privacy.includes(token))
                problems.push(`${locale}: missing ${token}`);
        if (privacy.includes(BRIEF13[locale].oldCarveOut))
            problems.push(
                `${locale}: still has "${BRIEF13[locale].oldCarveOut}"`,
            );
    }
    expect(problems).toEqual([]);
});

test("every locale's privacy policy discloses the home page's aggregate stats threshold", () => {
    const missing = SITE_LOCALES.filter(
        (l) => !allText(PRIVACY[l]!).includes(BRIEF13[l].aggregateStats),
    );
    expect(missing).toEqual([]);
});

// Goals history (nutrition_goals_history): a new per-user table goes into the
// export, deleteAllUserData and the privacy policy together. Each locale must
// say a dated copy is kept when goals change (the Goals bullet), name the
// history where stored data is listed (retention and erasure), and name it in
// the Access and portability bullet; the terms' export paragraph names it too.
const GOALS_HISTORY: Record<
    SiteLocale,
    { dated: string; stored: string; access: string; terms: string }
> = {
    en: {
        dated: "Each time they change, we also keep a dated copy",
        stored: "goals and their change history",
        access: "the history of your goal changes",
        terms: "goals, goal history,",
    },
    de: {
        dated: "Jedes Mal, wenn sie sich ändern, bewahren wir außerdem eine datierte Kopie",
        stored: "Ziele samt dem Verlauf ihrer Änderungen",
        access: "den Verlauf deiner Zieländerungen",
        terms: "Zielen, dem Zielverlauf,",
    },
    es: {
        dated: "Cada vez que cambian, guardamos además una copia con fecha",
        stored: "tus objetivos y el historial de sus cambios, tus ajustes",
        access: "tus objetivos y el historial de sus cambios",
        terms: "objetivos, historial de objetivos,",
    },
    fr: {
        dated: "Chaque fois qu'ils changent, nous conservons aussi une copie datée",
        stored: "tes objectifs et l'historique de leurs modifications, tes réglages",
        access: "tes objectifs et l'historique de leurs modifications",
        terms: "l'historique de tes objectifs",
    },
    it: {
        dated: "Ogni volta che cambiano conserviamo anche una copia datata",
        stored: "gli obiettivi e la cronologia delle loro modifiche, le impostazioni",
        access: "i tuoi obiettivi e la cronologia delle loro modifiche",
        terms: "cronologia degli obiettivi",
    },
    nl: {
        dated: "Telkens als ze veranderen, bewaren we ook een gedateerde kopie",
        stored: "doelen en de geschiedenis van je doelwijzigingen, profielinstellingen",
        access: "je doelen en de geschiedenis van je doelwijzigingen",
        terms: "doelgeschiedenis",
    },
    pl: {
        dated: "Za każdym razem, gdy się zmieniają, zachowujemy też kopię z datą",
        stored: "cele wraz z historią ich zmian, ustawienia profilu",
        access: "cele wraz z historią ich zmian",
        terms: "historię celów",
    },
    uk: {
        dated: "Щоразу, коли вони змінюються, ми також зберігаємо копію з датою",
        stored: "їхніх змін, налаштування профілю",
        access: "цілі та історія їхніх змін",
        terms: "історії цілей",
    },
    zh: {
        dated: "保留一份注明日期的副本",
        stored: "目标及其更改历史记录",
        access: "目标和目标更改历史记录",
        terms: "目标历史记录",
    },
    ja: {
        dated: "目標が変わるたびに日付付きの控えも保存し",
        stored: "目標とその変更履歴、プロフィール設定",
        access: "目標とその変更履歴",
        terms: "目標の変更履歴",
    },
    tr: {
        dated: "Her değiştiklerinde ayrıca tarihli bir kopyasını saklıyoruz",
        stored: "hedefler ve değişiklik geçmişleri, profil ayarların",
        access: "hedeflerin ve hedef değişikliklerinin geçmişi",
        terms: "hedef geçmişi",
    },
};

test("every locale's privacy policy and terms name the goals history", () => {
    const problems: string[] = [];
    const count = (text: string, token: string) => text.split(token).length - 1;
    for (const locale of SITE_LOCALES) {
        const t = GOALS_HISTORY[locale];
        const privacy = allText(PRIVACY[locale]!);
        if (!privacy.includes(t.dated)) problems.push(`${locale}: dated copy`);
        if (!privacy.includes(t.access))
            problems.push(`${locale}: access and portability`);
        // Retention and erasure both list stored data.
        if (count(privacy, t.stored) < 2)
            problems.push(`${locale}: retention or erasure`);
        if (!allText(TERMS[locale]!).includes(t.terms))
            problems.push(`${locale}: terms export`);
    }
    expect(problems).toEqual([]);
});

// Weekly calorie plan (nutrition_goals.rebalance): the Goals bullet says what is
// stored once it is switched on, and the partner paragraph says a partner does
// not see the reductions, in every locale.
const CALORIE_PLAN: Record<SiteLocale, { plan: string; notShared: string }> = {
    en: {
        plan: "If you switch on the optional weekly calorie plan",
        notShared: "any temporary calorie reductions",
    },
    de: {
        plan: "Wenn du den optionalen wöchentlichen Kalorienplan einschaltest",
        notShared: "etwaige vorübergehende Kalorienabzüge",
    },
    es: {
        plan: "Si activas el plan semanal de calorías opcional",
        notShared: "cualquier reducción temporal de calorías",
    },
    fr: {
        plan: "Si tu actives le plan calorique hebdomadaire facultatif",
        notShared: "tes éventuelles réductions temporaires de calories",
    },
    it: {
        plan: "Se attivi il piano calorico settimanale facoltativo",
        notShared: "le eventuali riduzioni temporanee delle calorie",
    },
    ja: {
        plan: "任意の週間カロリープランをオンにした場合は",
        notShared: "一時的なカロリー目標の引き下げ",
    },
    nl: {
        plan: "Als je het optionele wekelijkse calorieplan inschakelt",
        notShared: "eventuele tijdelijke calorieverlagingen",
    },
    pl: {
        plan: "Jeśli włączysz opcjonalny tygodniowy plan kalorii",
        notShared: "ewentualnych tymczasowych obniżek kalorii",
    },
    tr: {
        plan: "İsteğe bağlı haftalık kalori planını açarsan",
        notShared: "varsa geçici kalori azalmalarını",
    },
    uk: {
        plan: "Якщо ти ввімкнеш необов’язковий тижневий план калорій",
        notShared: "будь-яких тимчасових зменшень калорій",
    },
    zh: {
        plan: "如果你开启可选的每周热量计划",
        notShared: "任何临时热量下调",
    },
};

test("every locale's privacy policy names the weekly calorie plan and keeps it from a partner", () => {
    const missing: string[] = [];
    for (const locale of SITE_LOCALES) {
        const { plan, notShared } = CALORIE_PLAN[locale];
        const privacy = allText(PRIVACY[locale]!);
        if (!privacy.includes(plan)) missing.push(`${locale}: stored plan`);
        if (!privacy.includes(notShared)) missing.push(`${locale}: partner`);
    }
    expect(missing).toEqual([]);
});

// Nutrient sources (nutrient_sources, source_detail on meals, meal_items,
// saved_meals and saved_meal_items): each nutrient value records where it came
// from, and the export carries that, so the Access and portability bullet must
// say so in every locale. Pinned on the bullet, not on the whole policy, so a
// reworded meal-log sentence elsewhere does not trip it.
const NUTRIENT_SOURCES_ACCESS: Record<SiteLocale, string> = {
    en: "where each nutrient value came from",
    de: "der Herkunft jedes Nährwerts",
    es: "el origen de cada valor nutricional",
    fr: "l'origine de chaque valeur nutritionnelle",
    it: "l'origine di ogni valore nutrizionale",
    nl: "de herkomst van elke voedingswaarde",
    pl: "pochodzenie każdej wartości odżywczej",
    uk: "походження кожного поживного значення",
    zh: "每个营养值的来源",
    ja: "各栄養値の出典",
    tr: "her besin değerinin kaynağıyla",
};

test("every locale's privacy policy says the export carries nutrient sources", () => {
    const missing = SITE_LOCALES.filter(
        (l) => !allText(PRIVACY[l]!).includes(NUTRIENT_SOURCES_ACCESS[l]),
    );
    expect(missing).toEqual([]);
});

// Sleep (sleep_log): health data of its own, so the English policy names it in
// every list of stored data, the consent note names it, and every locale's
// Access and portability bullet names its file.
test("the privacy policy, terms and consent note name sleep", () => {
    const privacy = allText(PRIVACY.en!);
    for (const phrase of [
        "<strong>Sleep</strong>",
        "nothing about sleep is read from Apple Health",
        "body measurement, active calorie, sleep, and goal data",
        "active calories, sleep and alcohol are health data",
        "A sleep entry is corrected by deleting it",
    ])
        expect(privacy).toContain(phrase);
    // Retention and erasure.
    expect(privacy.split("active calorie and sleep logs").length - 1).toBe(2);
    expect(allText(TERMS.en!)).toContain("active calories, sleep, goals");
    expect(LOGIN.en.consentNote).toContain("sleep");
    expect(
        SITE_LOCALES.filter((l) => !allText(PRIVACY[l]!).includes("sleep.csv")),
    ).toEqual([]);
});

// Saved meals (saved_meals, saved_meal_items, meal_items): a new per-user table
// goes into the export, deleteAllUserData and the privacy policy together. Each
// locale must name saved meals where stored data is listed, name them in the
// Access and portability bullet, and the terms' export paragraph names them too.
const SAVED_MEALS: Record<
    SiteLocale,
    {
        stored: string;
        access: string;
        terms: string;
        /** The Rectification bullet: saved meals can be corrected and deleted. */
        rectification: string;
        /** /tools#delete-account: what deleting the account removes. */
        deleteAccount: string;
        /** The comparison pages' "Import & own your data" card. */
        altCard: string;
    }
> = {
    en: {
        stored: "saved meals",
        access: "your saved meals (saved_meals.csv)",
        terms: "saved meals and their ingredients",
        rectification: "body measurement entry or any saved meal",
        deleteAccount: "your meals, saved meals, water",
        altCard: "one ZIP with your meals, saved meals, water",
    },
    de: {
        stored: "Gespeicherte Mahlzeiten",
        access: "deine gespeicherten Mahlzeiten (saved_meals.csv)",
        terms: "gespeicherten Mahlzeiten und deren Zutaten",
        rectification: "oder eine gespeicherte Mahlzeit zu korrigieren",
        deleteAccount:
            "deine Mahlzeiten, deine gespeicherten Mahlzeiten, Wasser-",
        altCard:
            "ein ZIP mit deinen Mahlzeiten, gespeicherten Mahlzeiten, Wasser",
    },
    es: {
        stored: "una comida que guardas con un nombre",
        access: "comidas guardadas (saved_meals.csv) y sus ingredientes (saved_meal_items.csv)",
        terms: "tus comidas guardadas y sus ingredientes",
        rectification: "y cualquier comida guardada",
        deleteAccount: "tus comidas, comidas guardadas, agua",
        altCard: "un ZIP con tus comidas, comidas guardadas, agua",
    },
    fr: {
        stored: "Repas sauvegardés",
        access: "saved_meals.csv",
        terms: "repas sauvegardés",
        rectification: "et n'importe quel repas sauvegardé",
        deleteAccount: "tes repas, tes repas sauvegardés, tes entrées d'eau",
        altCard:
            "un ZIP avec tes repas, tes repas sauvegardés, ton hydratation",
    },
    it: {
        stored: "Pasti salvati",
        access: "i tuoi pasti salvati (saved_meals.csv)",
        terms: "pasti salvati e i loro ingredienti",
        rectification: "e qualsiasi pasto salvato",
        deleteAccount: "pasti, pasti salvati, acqua",
        altCard: "un unico ZIP con pasti, pasti salvati, acqua",
    },
    nl: {
        stored: "Opgeslagen maaltijden",
        access: "opgeslagen maaltijden (saved_meals.csv)",
        terms: "opgeslagen maaltijden en hun ingrediënten",
        rectification: "of een opgeslagen maaltijd te corrigeren",
        deleteAccount: "je maaltijden, opgeslagen maaltijden, water",
        altCard: "met je maaltijden, opgeslagen maaltijden, water",
    },
    pl: {
        stored: "<strong>Zapisane posiłki</strong>",
        access: "zapisane posiłki (saved_meals.csv)",
        terms: "zapisane posiłki wraz ze składnikami",
        rectification: "lub zapisanego posiłku",
        deleteAccount: "Twoje posiłki, zapisane posiłki, wodę",
        altCard: "jeden ZIP z posiłkami, zapisanymi posiłkami, wodą",
    },
    uk: {
        stored: "Збережені страви",
        access: "saved_meals.csv",
        terms: "збережених страв та їхніх інгредієнтів",
        rectification: "а також збережену страву",
        deleteAccount: "твої прийоми їжі, збережені страви, воду",
        altCard: "прийоми їжі, збережені страви, вода",
    },
    zh: {
        stored: "名称、描述、默认膳食类型",
        access: "常用餐食 (saved_meals.csv)",
        terms: "常用餐食及食材",
        rectification: "常用餐食或计划餐食",
        deleteAccount: "饮食记录、常用餐食、水",
        altCard: "饮食记录、常用餐食",
    },
    ja: {
        stored: "名前を付けて保存した食事の、名前、説明、既定の食事の種類、1食分あたりの数値",
        access: "保存した食事（saved_meals.csv）",
        terms: "保存した食事とその材料",
        rectification: "記録や保存した食事の修正や削除",
        deleteAccount: "食事、保存した食事、水分",
        altCard: "食事・保存した食事・水分",
    },
    tr: {
        stored: "Kayıtlı yemekler",
        access: "saved_meals.csv",
        terms: "kayıtlı yemekler ve malzemeleri",
        rectification: "ya da kayıtlı bir yemeği düzeltmesini",
        deleteAccount: "yemeklerini, kayıtlı yemeklerini, suyunu",
        altCard: "yemeklerin, kayıtlı yemeklerin, suyun",
    },
};

test("every locale's privacy policy and terms name saved meals", () => {
    const problems: string[] = [];
    for (const locale of SITE_LOCALES) {
        const t = SAVED_MEALS[locale];
        const privacy = allText(PRIVACY[locale]!);
        if (!privacy.includes(t.stored))
            problems.push(`${locale}: stored data`);
        if (!privacy.includes(t.access))
            problems.push(`${locale}: access and portability`);
        if (!allText(TERMS[locale]!).includes(t.terms))
            problems.push(`${locale}: terms export`);
    }
    expect(problems).toEqual([]);
});

// Saved meals can be corrected and deleted (update_saved_meal,
// delete_saved_meal) and are removed with the account and carried in the
// export, so every place a locale enumerates the user's data names them: the
// Rectification bullet, /tools#delete-account and the comparison pages'
// export card. English-only pins let the other nine drift unnoticed.
test("every locale names saved meals in rectification, account deletion and the export card", () => {
    const problems: string[] = [];
    for (const locale of SITE_LOCALES) {
        const t = SAVED_MEALS[locale];
        if (!allText(PRIVACY[locale]!).includes(t.rectification))
            problems.push(`${locale}: rectification`);
        const answer =
            TOOLS_COPY[locale]!.troubleshooting.items["delete-account"]
                .answerHtml;
        if (!answer.includes(t.deleteAccount))
            problems.push(`${locale}: /tools#delete-account`);
        const card = altUiFor(locale).app.features.find((f) =>
            f.body.includes("ZIP"),
        );
        if (!card?.body.includes(t.altCard))
            problems.push(`${locale}: comparison-page export card`);
    }
    expect(problems).toEqual([]);
});

// search_meals now also matches ingredient names and lists saved meals; the
// /tools entry says so in every locale, naming saved meals with the same word
// the privacy policy uses.
const SEARCH_MEALS_SAVED: Record<SiteLocale, string> = {
    en: "lists your saved meals whose name, description or ingredients match",
    de: "gespeicherte Mahlzeiten, deren Name, Beschreibung oder Zutaten passen",
    es: "tus comidas guardadas cuyo nombre, descripción o ingredientes coinciden",
    fr: "tes repas sauvegardés dont le nom, la description ou les ingrédients correspondent",
    it: "i tuoi pasti salvati il cui nome, descrizione o ingredienti corrispondono",
    nl: "opgeslagen maaltijden waarvan de naam, beschrijving of ingrediënten overeenkomen",
    pl: "zapisane posiłki, których nazwa, opis lub składniki pasują",
    uk: "збережені страви, чия назва, опис чи інгредієнти збігаються",
    zh: "名称、描述或成分相匹配的餐食",
    ja: "名前・説明・材料が一致する保存した食事",
    tr: "adı, açıklaması ya da malzemeleri eşleşen kayıtlı yemeklerini",
};

test("every locale's search_meals entry names ingredient and saved-meal matches", () => {
    const problems: string[] = [];
    for (const locale of SITE_LOCALES) {
        const text = TOOLS_COPY[locale]!.tools.search_meals!.description;
        if (!text.includes(SEARCH_MEALS_SAVED[locale]))
            problems.push(`${locale}: search_meals`);
    }
    expect(problems).toEqual([]);
});

// Inserting "saved meals" into the retention sentence once left the genitive
// chain "d'hydratation, de poids" (fr) / "wody, wagi" (pl) hanging off it.
test("the French and Polish retention sentences keep each category its own phrase", () => {
    const fr = allText(PRIVACY.fr!);
    expect(fr).toContain(
        "Tes journaux de repas, d'hydratation, de poids et de mensurations, tes repas sauvegardés, tes objectifs",
    );
    expect(fr).not.toContain("tes repas sauvegardés, d'hydratation");
    const pl = allText(PRIVACY.pl!);
    expect(pl).toContain(
        "Twoje wpisy posiłków, wody, wagi i wymiarów ciała, zapisane posiłki, cele",
    );
    expect(pl).not.toContain("zapisane posiłki, wody");
});

// validateItems makes only fiber, total sugar and added sugar all-or-none
// across items; alcohol and caffeine are summed over the items that carry
// them. A rule saying "every item or none" for all of them would push a
// caffeine_mg 0 onto the toast beside a latte.
test("every locale's log_meal items text names the all-or-none and per-item nutrients", () => {
    const problems: string[] = [];
    for (const locale of SITE_LOCALES) {
        const items = TOOLS_COPY[locale]!.tools.log_meal!.params.items ?? "";
        const pos = (key: string) => items.indexOf(`<code>${key}</code>`);
        for (const key of [
            "fiber_g",
            "sugar_g",
            "added_sugar_g",
            "alcohol_g",
            "caffeine_mg",
        ])
            if (pos(key) < 0) problems.push(`${locale}: no ${key}`);
        // The three all-or-none keys come before the two per-item ones, so
        // each group is stated as its own clause.
        if (pos("added_sugar_g") > pos("alcohol_g"))
            problems.push(`${locale}: groups out of order`);
    }
    expect(problems).toEqual([]);
    expect(TOOLS_COPY.en!.tools.log_meal!.params.items).toContain(
        "<code>alcohol_g</code> and <code>caffeine_mg</code> only on the items that contain them",
    );
});

// log_saved_meal's item_amounts are what was actually eaten in this entry:
// servings scales the saved meal first, then item_amounts set single items.
// The public docs must not describe them as a bare "new amount".
test("the /tools log_saved_meal text describes item_amounts as amounts actually eaten", () => {
    const en = TOOLS_COPY.en!.tools.log_saved_meal!;
    expect(en.params.item_amounts).toContain("actually eaten in this entry");
    expect(en.params.item_amounts).toContain(
        "Servings scales the saved meal first",
    );
    expect(en.description).toContain("set to the amount actually eaten");
    for (const locale of SITE_LOCALES) {
        expect(
            TOOLS_COPY[locale]!.tools.log_saved_meal!.params.item_amounts,
            `${locale}: item_amounts still reads as a bare "new amount"`,
        ).not.toMatch(
            /^(New amounts|Neue Mengen|Nuevas cantidades|Nouvelles quantités|Nuove quantità|個々の材料の新しい分量|Nieuwe hoeveelheden|Nowe ilości|Tek tek malzemeler için yeni|Нові кількості)/,
        );
    }
});

test("every locale's terms restrict use to supported regions and sanctions law", () => {
    const missing = SITE_LOCALES.filter(
        (l) => !allText(TERMS[l]!).includes(BRIEF13[l].regions),
    );
    expect(missing).toEqual([]);
});

test("every locale's login consent note names health data and keeps both links", () => {
    const problems: string[] = [];
    for (const locale of SITE_LOCALES) {
        const note = LOGIN[locale].consentNote;
        if (!note.includes(BRIEF13[locale].healthConsent))
            problems.push(`${locale}: no health-data consent`);
        for (const token of ["{terms}", "{privacy}"])
            if (!note.includes(token)) problems.push(`${locale}: no ${token}`);
    }
    expect(problems).toEqual([]);
});

// ------------------------------------------------ /tools troubleshooting

const troubleshootingLocales = Object.entries(TOOLS_COPY) as [
    SiteLocale,
    ToolsDoc,
][];

// gen-tools.ts writes one page per TOOLS_COPY entry; the section is the last
// thing on it, with its own jump-bar pill, and its entries are in id order.
test("every locale's /tools renders the Troubleshooting section last, in order", async () => {
    for (const [locale] of troubleshootingLocales) {
        const path =
            locale === "en"
                ? "./public/tools.html"
                : `./public/${locale}/tools.html`;
        const html = normalize(await Bun.file(path).text());
        expect(html, `${path}: section`).toContain('id="troubleshooting"');
        expect(html, `${path}: Help pill`).toMatch(
            /<a class="nm-chip tools-chip" href="#troubleshooting"/,
        );
        const ids = [...html.matchAll(/<details id="([^"]+)"/g)]
            .map((m) => m[1])
            .filter((id) =>
                (TROUBLESHOOTING_IDS as readonly string[]).includes(id!),
            );
        expect(ids, `${path}: entry order`).toEqual([...TROUBLESHOOTING_IDS]);
        const lastCategory = CATEGORIES[CATEGORIES.length - 1]!;
        expect(
            html.indexOf('id="troubleshooting"'),
            `${path}: section comes after the last category`,
        ).toBeGreaterThan(html.indexOf(`id="${lastCategory}"`));
    }
});

// The footer (site-partials.ts footer(), on every page from all five
// generators) links to the section in its own locale, under the section's
// own title — so a stale page from a generator that wasn't re-run fails here.
test("every page's footer links to its locale's Troubleshooting section", async () => {
    for (const [locale, doc] of troubleshootingLocales)
        expect(chromeFor(locale).footer.troubleshooting, locale).toBe(
            doc.troubleshooting.title,
        );
    let pages = 0;
    for await (const scanned of new Bun.Glob("public/**/*.html").scan(".")) {
        const file = scanned.replaceAll("\\", "/");
        if (file.startsWith("public/widgets/")) continue;
        const html = await Bun.file(file).text();
        if (!html.includes('<footer class="footer">')) continue;
        const locale =
            SITE_LOCALES.find(
                (l) => l !== "en" && file.startsWith(`public/${l}/`),
            ) ?? "en";
        expect(html, file).toContain(
            `<a href="${pathFor(locale, "/tools")}#troubleshooting">${chromeFor(locale).footer.troubleshooting}</a>`,
        );
        pages++;
    }
    expect(pages).toBeGreaterThan(SITE_LOCALES.length * 5);
});

const answerHrefs = (doc: ToolsDoc) =>
    TROUBLESHOOTING_IDS.flatMap((id) =>
        [
            ...doc.troubleshooting.items[id].answerHtml.matchAll(
                /href="([^"]*)"/g,
            ),
        ].map((m) => ({ id, href: m[1]! })),
    );

// answerHtml is plain data with no pathFor(): a "/privacy" link would send a
// German reader to the English page.
test("troubleshooting answers link only to #anchors, https:// or mailto:", () => {
    const bad: string[] = [];
    for (const [locale, doc] of troubleshootingLocales)
        for (const { id, href } of answerHrefs(doc))
            if (!/^(#|https:\/\/|mailto:)/.test(href) || href.startsWith("/"))
                bad.push(`${locale} ${id}: ${href}`);
    expect(bad).toEqual([]);
});

test("troubleshooting #anchors resolve and ids collide with nothing", () => {
    const toolNames = new Set(TOOLS.map((t) => t.name));
    const targets = new Set<string>([...toolNames, ...TROUBLESHOOTING_IDS]);
    const dangling: string[] = [];
    for (const [locale, doc] of troubleshootingLocales)
        for (const { id, href } of answerHrefs(doc))
            if (href.startsWith("#") && !targets.has(href.slice(1)))
                dangling.push(`${locale} ${id}: ${href}`);
    expect(dangling).toEqual([]);
    for (const id of [...TROUBLESHOOTING_IDS, "troubleshooting"]) {
        expect(toolNames.has(id), `${id} is also a tool name`).toBe(false);
        expect(
            (CATEGORIES as string[]).includes(id),
            `${id} is also a category id`,
        ).toBe(false);
    }
});

// The copy restates limits from the code. Each value is scraped from its
// source, so changing a constant fails here until all 10 locale files say so.
const scrape = async (path: string, re: RegExp): Promise<string> => {
    const m = re.exec(await Bun.file(path).text());
    if (!m?.[1]) throw new Error(`${path}: ${re} matched nothing`);
    return m[1];
};
const LIMIT = await scrape(
    "./src/rate-limit.ts",
    /const LIMIT_PER_WINDOW = (\d+);/,
);
const AUTH_LIMIT = await scrape(
    "./src/rate-limit.ts",
    /const AUTH_LIMIT_PER_WINDOW = (\d+);/,
);
const STRIKES = await scrape(
    "./src/rate-limit.ts",
    /const BAN_STRIKE_THRESHOLD = (\d+);/,
);
const BANS = (
    await scrape(
        "./src/rate-limit.ts",
        /const BAN_DURATIONS_MS = \[([\d,\s]+)\]\.map\(\(m\) => m \* 60_000\);/,
    )
)
    .split(",")
    .map((n) => n.trim())
    .filter(Boolean);
const SESSION_MIN = await scrape(
    "./src/oauth.ts",
    /const SESSION_TTL_MS = (\d+) \* 60 \* 1000;/,
);
const REFRESH_DAYS = await scrape(
    "./src/oauth.ts",
    /const REFRESH_TOKEN_TTL_SECONDS = (\d+) \* 24 \* 60 \* 60;/,
);
const EXPORT_MIN = await scrape(
    "./src/export.ts",
    /const EXPORT_TTL_SECONDS = 60 \* (\d+);/,
);
// The USDA lookup's pause, per-user cap and cache lifetime, as the copy
// states them. The pause and the cache are written as `N * 60 * 1000` and
// `N * 24 * 60 * 60 * 1000`, so the scrape reads the leading factor.
const USDA_PAUSE_MIN = await scrape(
    "./src/usda.ts",
    /export const USDA_PAUSE_MS = 60 \* (\d+) \* 1000;/,
);
const USDA_USER_CAP = await scrape(
    "./src/usda.ts",
    /export const USDA_USER_HOURLY_CAP = (\d+);/,
);
const USDA_CACHE_DAYS = await scrape(
    "./src/usda.ts",
    /export const USDA_CACHE_TTL_MS = (\d+) \* 24 \* 60 \* 60 \* 1000;/,
);
const FIRST_BAN = BANS[0]!;
/** "05:00" — the local time a day closes for Apple Health sync. */
const CLOSE_TIME = `${String(HEALTH_SYNC_CLOSE_HOUR).padStart(2, "0")}:00`;
const LAST_BAN = BANS[BANS.length - 1]!;

// Which numbers each entry must carry, in every language.
const PINNED_DIGITS: Partial<Record<TroubleshootingId, string[]>> = {
    "cannot-connect": [REFRESH_DAYS],
    "session-expired": [SESSION_MIN],
    "rate-limited": [LIMIT, AUTH_LIMIT, STRIKES, FIRST_BAN],
    "export-link": [EXPORT_MIN],
    "usda-unavailable": [USDA_PAUSE_MIN, USDA_USER_CAP, USDA_CACHE_DAYS],
    // Apple Health sync: the 05:00 close is pinned separately below (it is a
    // clock time, not a bare number).
    "health-sync-yesterday": [
        String(HEALTH_SYNC_WINDOW_DAYS),
        String(HEALTH_SYNC_MAX_BACKFILL_DAYS),
    ],
    "health-sync-higher": [String(HEALTH_SYNC_WINDOW_DAYS)],
    "health-sync-stopped": [
        String(HEALTH_SYNC_LINK_IDLE_DAYS),
        String(HEALTH_SYNC_LINK_MAX_DAYS),
        String(HEALTH_SYNC_CONNECT_TTL_MINUTES),
    ],
};

test("the English troubleshooting copy states the limits in the code", () => {
    const items = TOOLS_COPY.en!.troubleshooting.items;
    const capText = LAST_BAN === "60" ? "an hour" : `${LAST_BAN} minutes`;
    const expected: [TroubleshootingId, string][] = [
        ["cannot-connect", `at least every ${REFRESH_DAYS} days`],
        ["session-expired", `${SESSION_MIN} minutes`],
        ["rate-limited", `${LIMIT} requests a minute`],
        ["rate-limited", `${AUTH_LIMIT} requests a minute`],
        ["rate-limited", `${STRIKES} rejected connection attempts`],
        ["rate-limited", `${FIRST_BAN} minutes`],
        ["rate-limited", `at most ${capText}`],
        ["export-link", `${EXPORT_MIN} minutes`],
        ["usda-unavailable", `pauses calls for ${USDA_PAUSE_MIN} minutes`],
        ["usda-unavailable", `${USDA_USER_CAP} USDA lookups in the last hour`],
        ["usda-unavailable", `in the last ${USDA_CACHE_DAYS} days`],
        ["health-sync-yesterday", `at ${CLOSE_TIME} the next morning`],
        ["health-sync-yesterday", `the last ${HEALTH_SYNC_WINDOW_DAYS} days`],
        [
            "health-sync-yesterday",
            `up to ${HEALTH_SYNC_MAX_BACKFILL_DAYS} earlier days`,
        ],
        ["health-sync-higher", `the last ${HEALTH_SYNC_WINDOW_DAYS} days`],
        [
            "health-sync-stopped",
            `${HEALTH_SYNC_LINK_IDLE_DAYS} days without a sync`,
        ],
        [
            "health-sync-stopped",
            `${HEALTH_SYNC_LINK_MAX_DAYS} days after connecting`,
        ],
        [
            "health-sync-stopped",
            `within ${HEALTH_SYNC_CONNECT_TTL_MINUTES} minutes`,
        ],
    ];
    for (const [id, phrase] of expected)
        expect(items[id].answerHtml, `${id}`).toContain(phrase);
});

test("the ban cap is still the hour every locale's prose names", () => {
    // PINNED_DIGITS can't pin the cap: every locale writes it as "an hour" in
    // words. A different last BAN_DURATIONS_MS entry means rewriting that
    // phrase in every translations/<locale>.json, not just English.
    expect(LAST_BAN, "update 'at most an hour' in every locale").toBe("60");
});

test("every locale's troubleshooting copy carries the same numbers", () => {
    const missing: string[] = [];
    for (const [locale, doc] of troubleshootingLocales)
        for (const [id, digits] of Object.entries(PINNED_DIGITS) as [
            TroubleshootingId,
            string[],
        ][])
            for (const d of digits)
                if (
                    !new RegExp(`(?<!\\d)${d}(?!\\d)`).test(
                        doc.troubleshooting.items[id].answerHtml,
                    )
                )
                    missing.push(`${locale} ${id}: ${d}`);
    expect(missing).toEqual([]);
});

// ------------------------------------------------ Apple Health sync

// The sync's numbers are restated in prose in four places: the /tools
// troubleshooting entries (above), the privacy policy, the connect-link error
// page and the shortcut's build guide. Each is pinned against the constant in
// src/health-sync.ts, so changing one there fails here until every locale
// says so too.
test("every locale's troubleshooting names the 05:00 close and the shortcut", () => {
    const missing: string[] = [];
    for (const [locale, doc] of troubleshootingLocales) {
        const items = doc.troubleshooting.items;
        if (!items["health-sync-yesterday"].answerHtml.includes(CLOSE_TIME))
            missing.push(`${locale}: ${CLOSE_TIME}`);
        for (const id of [
            "health-sync-yesterday",
            "health-sync-stopped",
        ] as const)
            if (!items[id].answerHtml.includes(HEALTH_SYNC_SHORTCUT_NAME))
                missing.push(`${locale} ${id}: ${HEALTH_SYNC_SHORTCUT_NAME}`);
    }
    expect(missing).toEqual([]);
});

// Apple Health can't lower a value, and "Delete All Data from Shortcuts" also
// wipes every other shortcut's samples: the decrease entry must say how to fix
// a day by hand without ever recommending that button.
test("the English health-sync-higher entry warns off Delete All Data", () => {
    const html =
        TOOLS_COPY.en!.troubleshooting.items["health-sync-higher"].answerHtml;
    expect(html).toContain("Show All Data");
    expect(html).toMatch(/Never use <strong>Delete All Data from Shortcuts/);
});

const hasNumber = (text: string, n: number) =>
    new RegExp(`(?<!\\d)${n}(?!\\d)`).test(text);

test("every locale's privacy policy states the sync's retention numbers", () => {
    const missing: string[] = [];
    for (const locale of SITE_LOCALES) {
        const privacy = allText(PRIVACY[locale]!);
        for (const n of [
            HEALTH_SYNC_RETENTION_DAYS,
            HEALTH_SYNC_CONNECT_TTL_MINUTES,
            HEALTH_SYNC_LINK_IDLE_DAYS,
            HEALTH_SYNC_LINK_MAX_DAYS,
        ])
            if (!hasNumber(privacy, n)) missing.push(`${locale}: ${n}`);
        if (!privacy.includes("Apple Health"))
            missing.push(`${locale}: Apple Health`);
    }
    expect(missing).toEqual([]);
});

test("every locale's expired connect-link page states its lifetime", () => {
    const missing = SITE_LOCALES.filter(
        (l) =>
            !hasNumber(
                HEALTH_SYNC_COPY[l].errors.expired.body,
                HEALTH_SYNC_CONNECT_TTL_MINUTES,
            ),
    );
    expect(missing).toEqual([]);
});

test("the shortcut build guide names the shortcut and the sync's numbers", async () => {
    const guide = await Bun.file("./docs/apple-health-shortcut.md").text();
    expect(guide).toContain(`\`${HEALTH_SYNC_SHORTCUT_NAME}\``);
    expect(guide).toContain(`${CLOSE_TIME} local time`);
    expect(guide).toContain(`last ${HEALTH_SYNC_WINDOW_DAYS} closed days`);
    expect(guide).toContain(`${HEALTH_SYNC_CONNECT_TTL_MINUTES} minutes`);
    expect(guide).toContain(`${HEALTH_SYNC_RETENTION_DAYS} days`);
});

// ------------------------------------------------ /apple-health

// The setup guide (scripts/gen-apple-health.ts, src/copy/apple-health*.ts)
// restates the sync's rules in prose, like the troubleshooting entries above:
// pinned against src/health-sync.ts in every locale.
const appleHealthLocales = Object.entries(APPLE_HEALTH) as [
    SiteLocale,
    AppleHealthDoc,
][];
const appleHealthText = (doc: AppleHealthDoc) => JSON.stringify(doc);
const appleHealthFile = (locale: SiteLocale) =>
    locale === "en"
        ? "./public/apple-health.html"
        : `./public/${locale}/apple-health.html`;

test("the Apple Health guide exists in every locale", () => {
    expect(Object.keys(APPLE_HEALTH).sort()).toEqual([...SITE_LOCALES].sort());
});

test("every locale's Apple Health guide states the sync's numbers and the shortcut name", () => {
    const missing: string[] = [];
    for (const [locale, doc] of appleHealthLocales) {
        const text = appleHealthText(doc);
        if (!text.includes(CLOSE_TIME))
            missing.push(`${locale}: ${CLOSE_TIME}`);
        if (!text.includes(HEALTH_SYNC_SHORTCUT_NAME))
            missing.push(`${locale}: ${HEALTH_SYNC_SHORTCUT_NAME}`);
        for (const n of [
            HEALTH_SYNC_WINDOW_DAYS,
            HEALTH_SYNC_RETENTION_DAYS,
            HEALTH_SYNC_CONNECT_TTL_MINUTES,
            HEALTH_SYNC_LINK_IDLE_DAYS,
            HEALTH_SYNC_LINK_MAX_DAYS,
        ])
            if (!hasNumber(text, n)) missing.push(`${locale}: ${n}`);
        // The automation's input is a literal the shortcut compares against.
        if (!text.includes("<code>auto</code>"))
            missing.push(`${locale}: <code>auto</code>`);
    }
    expect(missing).toEqual([]);
});

test("the English Apple Health guide restates the rules in the code", () => {
    const text = appleHealthText(APPLE_HEALTH.en);
    for (const phrase of [
        `<strong>${CLOSE_TIME}</strong> the next morning`,
        `the last ${HEALTH_SYNC_WINDOW_DAYS} days`,
        `the last ${HEALTH_SYNC_WINDOW_DAYS} finished days`,
        `for ${HEALTH_SYNC_RETENTION_DAYS} days`,
        `for ${HEALTH_SYNC_CONNECT_TTL_MINUTES} minutes`,
        `${HEALTH_SYNC_LINK_IDLE_DAYS} days without a sync`,
        `${HEALTH_SYNC_LINK_MAX_DAYS} days after connecting`,
        "Show All Data",
    ])
        expect(text, phrase).toContain(phrase);
    // Health can't lower a value, and "Delete All Data from Shortcuts" wipes
    // every other shortcut's samples too: only ever named to warn against it.
    expect(text).toMatch(/Never use <strong>Delete All Data from Shortcuts/);
    expect(text.split("Delete All Data from Shortcuts").length - 1).toBe(1);
    expect(text).not.toMatch(/whoop/i);
});

test("every built Apple Health guide links its troubleshooting entries and policy in its own locale", async () => {
    for (const [locale] of appleHealthLocales) {
        const html = await Bun.file(appleHealthFile(locale)).text();
        for (const id of [
            "health-sync-yesterday",
            "health-sync-higher",
            "health-sync-stopped",
        ])
            expect(html, `${locale} #${id}`).toContain(
                `href="${pathFor(locale, "/tools")}#${id}"`,
            );
        expect(html, `${locale} privacy`).toContain(
            `href="${pathFor(locale, "/privacy")}"`,
        );
        // No dead install button while an iCloud link is unpublished: one
        // button or one "coming soon" per shortcut, never both.
        const urls = [HEALTH_SYNC_SHORTCUT_URL, HEALTH_ACTIVITY_SHORTCUT_URL];
        for (const u of urls) if (u) expect(html).toContain(`href="${u}"`);
        const pending = html.split('class="ah-pending"').length - 1;
        expect(pending, `${locale} pending`).toBe(
            urls.filter((u) => !u).length,
        );
        if (urls.every((u) => !u))
            expect(html).not.toContain("icloud.com/shortcuts");
        // Both shortcuts are covered, by name, in every locale.
        expect(html).toContain(HEALTH_ACTIVITY_SHORTCUT_NAME);
        expect(html).toContain(HEALTH_SYNC_SHORTCUT_NAME);
    }
});

test("every page's footer links the Apple Health guide in its locale", async () => {
    let pages = 0;
    for await (const scanned of new Bun.Glob("public/**/*.html").scan(".")) {
        const file = scanned.replaceAll("\\", "/");
        if (file.startsWith("public/widgets/")) continue;
        const html = await Bun.file(file).text();
        if (!html.includes('<footer class="footer">')) continue;
        const locale =
            SITE_LOCALES.find(
                (l) => l !== "en" && file.startsWith(`public/${l}/`),
            ) ?? "en";
        expect(html, file).toMatch(
            new RegExp(
                `<a href="${pathFor(locale, "/apple-health")}"(?: aria-current="page")?>${chromeFor(locale).footer.appleHealth}</a>`,
            ),
        );
        pages++;
    }
    expect(pages).toBeGreaterThan(SITE_LOCALES.length * 5);
});

// Saved meals and meal ingredients on the landing page: the meta description
// (which also feeds og/twitter and the SoftwareApplication JSON-LD), the
// "What can I track?" answer and a FAQ entry of their own, in every locale.
// Matched case-insensitively on word stems so inflection and capitalisation
// don't matter.
// Stems for "saved meal" and "ingredient" as each index.<locale>.ts words them.
const LANDING_SAVED_MEALS: Record<
    SiteLocale,
    { saved: string; ingredient: string }
> = {
    en: { saved: "saved meal", ingredient: "ingredient" },
    de: { saved: "gespeichert", ingredient: "zutat" },
    es: { saved: "guardad", ingredient: "ingrediente" },
    fr: { saved: "sauvegard", ingredient: "ingrédient" },
    nl: { saved: "opgeslagen", ingredient: "ingrediënt" },
    pl: { saved: "zapisan", ingredient: "składnik" },
    it: { saved: "salvat", ingredient: "ingredient" },
    uk: { saved: "збережен", ingredient: "інгредієнт" },
    zh: { saved: "保存", ingredient: "成分" },
    ja: { saved: "保存", ingredient: "材料" },
    tr: { saved: "kayıtlı", ingredient: "malzeme" },
};

test("every locale's landing meta and FAQ mention saved meals and ingredients", () => {
    const en = INDEX.en!;
    // Locale FAQs mirror English entry for entry, so the English position
    // names the same question everywhere.
    const trackAt = en.faq.findIndex((f) => f.question === "What can I track?");
    const savedAt = en.faq.findIndex((f) =>
        f.question.startsWith("Can I save meals I eat often"),
    );
    expect(trackAt).toBeGreaterThanOrEqual(0);
    expect(savedAt).toBe(trackAt + 1);
    const problems: string[] = [];
    for (const locale of SITE_LOCALES) {
        const doc = INDEX[locale]!;
        const t = LANDING_SAVED_MEALS[locale];
        const has = (s: string | undefined, token: string) =>
            (s ?? "").toLocaleLowerCase(locale).includes(token);
        if (!has(doc.metaDescription, t.saved))
            problems.push(`${locale}: metaDescription`);
        if (!has(doc.ogDescription, t.saved))
            problems.push(`${locale}: ogDescription`);
        if (doc.faq.length !== en.faq.length)
            problems.push(`${locale}: faq has ${doc.faq.length} entries`);
        const track = doc.faq[trackAt]?.visibleHtml;
        if (!has(track, t.saved) || !has(track, t.ingredient))
            problems.push(`${locale}: "What can I track?" answer`);
        const saved = doc.faq[savedAt];
        if (!has(saved?.visibleHtml, t.saved))
            problems.push(`${locale}: saved-meals FAQ answer`);
    }
    expect(problems).toEqual([]);
});

// The saved-meal example slide: same position as English in every locale,
// quoting the demo card's figures (MEAL_CARDS["saved-meal"] in
// scripts/landing-cards.ts: 865 kcal, 95 g protein). A translation that drops
// the slide is otherwise only a "skipped" warning from gen-index.ts.
test("every locale has the saved-meal example slide with its figures", () => {
    const at = INDEX.en!.examples.slides.findIndex(
        (s) => s.id === "saved-meal",
    );
    // usda-food sits before it (after scan-barcode), so saved-meal moved to 4.
    expect(at).toBe(4);
    const problems: string[] = [];
    for (const locale of SITE_LOCALES) {
        const slides = INDEX[locale]!.examples.slides;
        const enIds = INDEX.en!.examples.slides.map((s) => s.id).join();
        if (slides.map((s) => s.id).join() !== enIds)
            problems.push(`${locale}: slide ids differ from English`);
        const slide = slides[at];
        if (slide?.id !== "saved-meal") {
            problems.push(`${locale}: no saved-meal slide at ${at}`);
            continue;
        }
        const reply = slide.messages[3];
        if (
            reply?.from !== "ai" ||
            !/(^|\D)865(\D|$)/.test(reply.text) ||
            !/(^|\D)95(\D|$)/.test(reply.text)
        )
            problems.push(`${locale}: reply must quote 865 kcal and 95 g`);
        if (Object.keys(slide.toolNotes).join() !== "log_saved_meal,save_meal")
            problems.push(`${locale}: toolNotes keys`);
        if (
            slide.cards?.length !== 1 ||
            slide.cards[0]!.kind !== "meal-logged" ||
            slide.cards[0]!.after !== 2 ||
            slide.cardMeals?.length !== 1
        )
            problems.push(`${locale}: card structure`);
    }
    expect(problems).toEqual([]);
});

// The landing page's public description of the USDA lookup and of saturated and
// trans fat (parts 1-4 of the FoodData Central work). Endorsement words are
// forbidden near USDA in every locale: USDA does not endorse this service.
const LANDING_TRACK_SATURATED = {
    en: /saturated/,
    de: /gesättigt/,
    es: /saturad/,
    fr: /satur/,
    nl: /verzadigd/,
    pl: /nasycon/,
    it: /saturi/,
    uk: /насичен/,
    zh: /饱和/,
    ja: /飽和/,
    tr: /doymuş/,
};

test("every locale's landing page names USDA and saturated fat in 'What can I track?'", () => {
    const en = INDEX.en!;
    const trackAt = en.faq.findIndex((f) => f.question === "What can I track?");
    expect(trackAt).toBeGreaterThanOrEqual(0);
    const problems: string[] = [];
    for (const locale of SITE_LOCALES) {
        const answer = INDEX[locale]!.faq[trackAt]?.visibleHtml ?? "";
        if (!answer.includes("USDA")) problems.push(`${locale}: no USDA`);
        if (!LANDING_TRACK_SATURATED[locale].test(answer))
            problems.push(`${locale}: no saturated fat`);
    }
    expect(problems).toEqual([]);
});

test("the English 'What can I track?' answer, visible and JSON-LD, names saturated and trans fat", () => {
    const { jsonLd, visible } = trackAnswers();
    for (const answer of [jsonLd!, visible!]) {
        const t = normalize(answer);
        expect(t).toContain("saturated and trans fat");
        expect(t).toContain("USDA FoodData Central");
    }
});

test("the English landing page no longer says it searches a food database", () => {
    const en = INDEX.en!;
    const howAnswers = en.faq.map((f) => f.visibleHtml).join("\n");
    expect(howAnswers).not.toContain("searching a food database");
    expect(en.why.newItems.join("\n")).not.toContain("estimated for you");
});

test("every locale's landing page has a featureList of 6 to 8 features", () => {
    const problems: string[] = [];
    for (const locale of SITE_LOCALES) {
        const list = INDEX[locale]!.featureList;
        if (!Array.isArray(list) || list.length < 6 || list.length > 8)
            problems.push(`${locale}: ${list?.length} features`);
        if (list?.some((f) => typeof f !== "string" || f.trim() === ""))
            problems.push(`${locale}: blank feature`);
    }
    expect(problems).toEqual([]);
});

test("the SoftwareApplication JSON-LD carries the featureList on every landing page", async () => {
    for (const locale of SITE_LOCALES) {
        const file =
            locale === "en"
                ? "./public/index.html"
                : `./public/${locale}/index.html`;
        const html = await Bun.file(file).text();
        const match = html.match(
            /"@type": "SoftwareApplication"[\s\S]*?"featureList": (\[[\s\S]*?\])/,
        );
        expect(
            match,
            `${locale}: no featureList in SoftwareApplication`,
        ).toBeTruthy();
        // gen-index.ts appends the dashboard section's item to the list.
        expect(JSON.parse(match![1]!)).toEqual([
            ...INDEX[locale]!.featureList,
            INDEX[locale]!.dashboard.featureListItem,
        ]);
    }
});

// Endorsement words, in every language the landing copy is written in, that must
// never sit within a sentence of USDA: the approved wording is "USDA FoodData
// Central values for generic foods when available, estimates otherwise".
const ENDORSEMENT_NEAR_USDA =
    /verif|certif|offici|endors|approv|zertif|verifi|oficial|certific|officiel|geverifieerd|officieel|zweryf|oficjaln|certificat|ufficial|verificat|onayl|resmi|перевір|офіц|схвал|認証|公式|承認|検証|tescil/i;

test("no landing copy says USDA verifies, certifies or endorses anything", () => {
    const problems: string[] = [];
    for (const locale of SITE_LOCALES) {
        const text = JSON.stringify(INDEX[locale]);
        for (const m of text.matchAll(/USDA/g)) {
            const from = Math.max(0, m.index! - 80);
            const window = text.slice(from, m.index! + 80);
            if (ENDORSEMENT_NEAR_USDA.test(window))
                problems.push(`${locale}: "${window}"`);
        }
    }
    expect(problems).toEqual([]);
});

test("the usda-unavailable question quotes the message src/usda.ts sends", async () => {
    const message = await scrape(
        "./src/usda.ts",
        /`(USDA data is unavailable until) \$\{/,
    );
    const question = TOOLS_COPY.en!.troubleshooting.items["usda-unavailable"];
    expect(question.question).toContain(message);
});

// The approved wording: "USDA FoodData Central values for generic foods when
// available, estimates otherwise". A sentence may name USDA beside an
// endorsement word only to deny it ("USDA does not endorse this service"), so
// a window with a negation in it is exempt. The English disclaimers are the
// reference; the other locales' negations are listed here.
const USDA_NEGATION =
    /\bnot\b|\bno\b|nicht|niet|\bnie\b|\bnon\b|değil|önermez|respald|ません|ていない|не |не$|\bnão\b|\bne\b/i;

const COPY_SOURCES = await (async () => {
    const out: [string, string][] = [];
    for await (const file of new Bun.Glob("*.ts").scan({ cwd: "./src/copy" }))
        out.push([
            `src/copy/${file}`,
            await Bun.file(`./src/copy/${file}`).text(),
        ]);
    for await (const file of new Bun.Glob("translations/*.json").scan({
        cwd: "./src/copy",
    }))
        out.push([
            `src/copy/${file}`,
            await Bun.file(`./src/copy/${file}`).text(),
        ]);
    out.push(["README.md", await Bun.file("./README.md").text()]);
    // The user-facing docs that README's detail moved to.
    for await (const file of new Bun.Glob("*.md").scan({ cwd: "./docs" }))
        out.push([`docs/${file}`, await Bun.file(`./docs/${file}`).text()]);
    out.push(["public/llms.txt", await Bun.file("./public/llms.txt").text()]);
    out.push(["server.json", await Bun.file("./server.json").text()]);
    return out;
})();

test("no copy source, README, docs page, llms.txt or server.json says USDA verifies, certifies or endorses anything", () => {
    const problems: string[] = [];
    for (const [file, text] of COPY_SOURCES)
        for (const m of text.matchAll(/USDA/g)) {
            const window = text.slice(
                Math.max(0, m.index! - 80),
                m.index! + 80,
            );
            if (
                ENDORSEMENT_NEAR_USDA.test(window) &&
                !USDA_NEGATION.test(window)
            )
                problems.push(`${file}: "${window}"`);
        }
    expect(problems).toEqual([]);
});

test("every locale's privacy policy and terms cite FoodData Central and disclaim endorsement", () => {
    const missing: string[] = [];
    for (const locale of SITE_LOCALES)
        for (const [name, docs] of [
            ["privacy", PRIVACY],
            ["terms", TERMS],
        ] as const) {
            const text = docs[locale] ? allText(docs[locale]) : "";
            if (!text.includes("https://fdc.nal.usda.gov/"))
                missing.push(`${locale} ${name}: no FoodData Central link`);
            if (
                !text.includes(
                    "U.S. Department of Agriculture, Agricultural Research Service",
                )
            )
                missing.push(`${locale} ${name}: no USDA citation`);
        }
    // The disclaimer is English-only: the citation's own words stay English in
    // every locale, and the English privacy policy carries the sentence.
    if (!allText(PRIVACY.en!).includes("USDA does not endorse this service"))
        missing.push("en privacy: no endorsement disclaimer");
    expect(missing).toEqual([]);
});

test("README and llms.txt carry the FoodData Central citation and the endorsement disclaimer", async () => {
    for (const file of ["./README.md", "./public/llms.txt"]) {
        const text = await Bun.file(file).text();
        expect(text, file).toContain(
            "U.S. Department of Agriculture, Agricultural Research Service",
        );
        expect(text, file).toContain("https://fdc.nal.usda.gov/");
        expect(text, file).toMatch(
            /not endorsed by the U\.S\. Department of Agriculture|does not endorse this service/,
        );
    }
});

test("no comparison copy in any locale names a database search", async () => {
    const problems: string[] = [];
    if (/database/i.test(await Bun.file("./src/copy/alt-ui.ts").text())) {
        problems.push("alt-ui.ts");
    }
    for await (const file of new Bun.Glob("translations/*.json").scan({
        cwd: "./src/copy",
    })) {
        const bundle = JSON.parse(
            await Bun.file(`./src/copy/${file}`).text(),
        ) as { altUi?: unknown };
        if (/database/i.test(JSON.stringify(bundle.altUi ?? ""))) {
            problems.push(file);
        }
    }
    expect(problems).toEqual([]);
});

test("every locale's FAQPage JSON-LD answers 'What can I track?' with USDA and saturated fat", async () => {
    const trackAt = INDEX.en!.faq.findIndex(
        (f) => f.question === "What can I track?",
    );
    const problems: string[] = [];
    for (const locale of SITE_LOCALES) {
        const file =
            locale === "en"
                ? "./public/index.html"
                : `./public/${locale}/index.html`;
        const html = await Bun.file(file).text();
        const blocks = [
            ...html.matchAll(
                /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g,
            ),
        ].map((m) => JSON.parse(m[1]!));
        const faq = blocks.find((b) => b["@type"] === "FAQPage");
        const question = INDEX[locale]!.faq[trackAt]!.question;
        const entry = faq?.mainEntity?.find(
            (q: { name: string }) => q.name === question,
        );
        const answer: string = entry?.acceptedAnswer?.text ?? "";
        if (!answer.includes("USDA"))
            problems.push(`${locale}: no USDA in JSON-LD`);
        if (!LANDING_TRACK_SATURATED[locale].test(answer))
            problems.push(`${locale}: no saturated fat in JSON-LD`);
    }
    expect(problems).toEqual([]);
});

// FoodData Central's suggested citation, verbatim from fdc.nal.usda.gov, with the
// access date filled in. Every place that cites it carries the same text.
const FDC_CITATION =
    "U.S. Department of Agriculture, Agricultural Research Service, Beltsville Human Nutrition Research Center. FoodData Central. [Internet]. [cited 2026-10-10]. Available from https://fdc.nal.usda.gov/.";

test("the FoodData Central citation is the site's own text in README, llms.txt and every privacy and terms page", async () => {
    const missing: string[] = [];
    for (const file of ["./README.md", "./public/llms.txt"]) {
        if (!(await Bun.file(file).text()).includes(FDC_CITATION))
            missing.push(file);
    }
    for (const locale of SITE_LOCALES)
        for (const docs of [PRIVACY, TERMS]) {
            const doc = docs[locale];
            if (doc && !allText(doc).includes(FDC_CITATION))
                missing.push(
                    `${locale} ${docs === PRIVACY ? "privacy" : "terms"}`,
                );
        }
    expect(missing).toEqual([]);
});

// Brand names are never re-formed or inflected in any locale: no hyphenated
// compounds on the name, no Turkish case ending after an apostrophe, no Polish
// case ending on GitHub or Patreon.
test("no copy file re-forms a brand name as a compound", async () => {
    const problems: string[] = [];
    for await (const file of new Bun.Glob("{*.ts,translations/*.json}").scan({
        cwd: "./src/copy",
    })) {
        const text = await Bun.file(`./src/copy/${file}`).text();
        if (/USDA-FoodData|FoodData Central-|Open Food Facts-/.test(text))
            problems.push(file);
    }
    expect(problems).toEqual([]);
});

test("no Turkish copy puts a case ending after a brand name's apostrophe", async () => {
    const problems: string[] = [];
    const text = await Bun.file("./src/copy/translations/tr.json").text();
    for (const m of text.matchAll(
        /(?:FoodData Central|Open Food Facts|USDA|Claude|ChatGPT|GitHub|Patreon)['’][a-zıöüçşğâîû]/g,
    ))
        problems.push(`translations/tr.json: ${m[0]}`);
    expect(problems).toEqual([]);
});

test("no Polish copy puts a case ending on GitHub or Patreon", async () => {
    const problems: string[] = [];
    const text = await Bun.file("./src/copy/translations/pl.json").text();
    for (const m of text.matchAll(/(?:GitHub|Patreon)(?:ie|owi|em|ach|a|u)\b/g))
        problems.push(`translations/pl.json: ${m[0]}`);
    expect(problems).toEqual([]);
});

// The landing page's database-search sub-lines were false once search_foods
// existed. Their old wording must not come back in any locale.
test("no landing copy in any locale says there is no database search", async () => {
    const OLD_CLAIMS = [
        "no database digging",
        "pas de recherche dans une base de données",
        "データベースを探し回る必要も",
        "Bez przekopywania bazy danych",
        "kein Suchen in Datenbanken",
        "geen database doorspitten",
        "niente ricerche nei database",
    ];
    const problems: string[] = [];
    const enText = await Bun.file("./src/copy/index.ts").text();
    for (const claim of OLD_CLAIMS)
        if (enText.includes(claim)) problems.push(`index.ts: ${claim}`);
    for await (const file of new Bun.Glob("translations/*.json").scan({
        cwd: "./src/copy",
    })) {
        const bundle = JSON.parse(
            await Bun.file(`./src/copy/${file}`).text(),
        ) as { index?: unknown };
        const text = JSON.stringify(bundle.index ?? "");
        for (const claim of OLD_CLAIMS)
            if (text.includes(claim)) problems.push(`${file}: ${claim}`);
    }
    expect(problems).toEqual([]);
});

// Each /tools card has a button that copies a link to it (site.js builds the
// URL from the page's own address plus data-copy-anchor), so its anchor must
// be the card's id and its label the locale's copyLinkLabel for that tool.
test("every /tools card has a copy-link button for its own anchor, in every locale", async () => {
    for (const locale of SITE_LOCALES) {
        const doc = TOOLS_COPY[locale]!;
        const html = await Bun.file(
            `./public${pathFor(locale, "/tools")}.html`,
        ).text();
        for (const tool of TOOLS) {
            const label = doc.ui.copyLinkLabel.replace("{tool}", tool.name);
            expect(doc.ui.copyLinkLabel, locale).toContain("{tool}");
            expect(
                html,
                `${locale}: ${tool.name} has no copy-link button`,
            ).toContain(
                `data-copy-anchor="${tool.name}" aria-label="${label}" title="${label}"`,
            );
            expect(html).toContain(
                `<article class="tool-card" id="${tool.name}"`,
            );
        }
    }
});

const copyTokens = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join(",");
const walkCopy = (en: unknown, tr: unknown, at: string, locale: string) => {
    if (typeof en === "string") {
        expect(typeof tr, `${locale} ${at}`).toBe("string");
        expect(`${locale} ${at}: ${copyTokens(tr as string)}`).toBe(
            `${locale} ${at}: ${copyTokens(en)}`,
        );
        expect(
            `${locale} ${at}: ${/<[a-z/]|&[a-z#]+;/i.test(tr as string)}`,
        ).toBe(`${locale} ${at}: false`);
        return;
    }
    if (en && typeof en === "object") {
        for (const k of Object.keys(en as object)) {
            const e = (en as Record<string, unknown>)[k];
            const t = (tr as Record<string, unknown>)[k];
            // Plural categories differ per language; check what exists.
            if (t === undefined && ["one", "few", "many"].includes(k)) continue;
            walkCopy(e, t, `${at}.${k}`, locale);
        }
    }
};

// Nutrition Wrapped's copy is inlined as JSON and set with textContent or
// drawn on a canvas by public/wrapped.js, which fills {tokens} itself. A
// translation that drops or renames a token prints it literally; one that
// adds markup prints the tags. Every locale keeps English's tokens, string
// for string, and no string carries markup or entities.
test("every locale's WrappedDoc keeps English's {tokens} and carries no markup", () => {
    for (const locale of SITE_LOCALES) {
        const doc = WRAPPED[locale];
        expect(doc, locale).toBeTruthy();
        walkCopy(WRAPPED.en, doc, "wrapped", locale);
        expect(doc.intro.title, locale).toContain("{year}");
    }
});

// The meal partner page's copy is used the same way by public/partner.js.
test("every locale's PartnerDoc keeps English's {tokens} and carries no markup", () => {
    for (const locale of SITE_LOCALES)
        walkCopy(PARTNER.en, PARTNER[locale], "partner", locale);
});

// The meal partner page (scripts/gen-partner.ts) also opens signed out, so
// its Sign out forms ship hidden and it names nobody.
test("every partner page has its own sign-in link, config and hidden sign-out", async () => {
    for (const locale of SITE_LOCALES) {
        const path = `./public${pathFor(locale, "/partner")}.html`;
        const html = await Bun.file(path).text();
        const json =
            /<script type="application\/json" id="partner-strings">(.*?)<\/script>/.exec(
                html,
            );
        const cfg = JSON.parse(json![1]!);
        expect(cfg.strings, path).toEqual(PARTNER[locale]);
        expect(cfg.loginHref).toBe(
            "/dashboard/login?return=partner" +
                (locale === "en" ? "" : `&locale=${locale}`),
        );
        expect(cfg.dashboardHref).toBe(pathFor(locale, "/dashboard"));
        expect(
            html.match(/<form class="dash-signout"[^>]* hidden>/g)?.length,
            path,
        ).toBe(2);
        expect(html, path).toContain(
            `href="${pathFor(locale, "/dashboard")}#today"`,
        );
        expect(html, path).toMatch(/src="\/partner\.js\?v=[0-9a-f]{10}"/);
        const dash = await Bun.file(
            `./public${pathFor(locale, "/dashboard")}.html`,
        ).text();
        expect(
            dash.split(`href="${pathFor(locale, "/partner")}"`).length - 1,
            `${locale} dashboard links`,
        ).toBe(2);
    }
});

// The first lines of public/partner.js, run for real: with no page elements
// to fill, the script stops right after it has dealt with the invite token.
test("partner.js moves an invite token out of the URL before anything else", async () => {
    const js = await Bun.file("./public/partner.js").text();
    const open = (hash: string, saved: string | null, broken = false) => {
        const urls: string[] = [];
        let token = saved;
        const fail = () => {
            if (broken) throw new Error("storage is off");
        };
        new Function("location", "history", "sessionStorage", "document", js)(
            { hash, pathname: "/de/partner", search: "?x=1" },
            { replaceState: (_: null, __: string, u: string) => urls.push(u) },
            {
                getItem: () => (fail(), token),
                setItem: (_: string, v: string) => {
                    fail();
                    token = v;
                },
                removeItem: () => {
                    fail();
                    token = null;
                },
            },
            { getElementById: () => null },
        );
        return { urls, token };
    };
    expect(open("#invite=abc_-123", null)).toEqual({
        urls: ["/de/partner?x=1"],
        token: "abc_-123",
    });
    // A new link replaces an older one; other fragments are left alone.
    expect(open("#invite=new", "old").token).toBe("new");
    expect(open("#main", "old")).toEqual({ urls: [], token: "old" });
    // Without storage the URL is still cleaned.
    expect(open("#invite=abc", null, true).urls).toEqual(["/de/partner?x=1"]);
});

test("partner.js sets text only, asks inside the page and logs nothing", async () => {
    const js = (await Bun.file("./public/partner.js").text()).replace(
        /\/\*[\s\S]*?\*\/|\/\/.*$/gm,
        "",
    );
    for (const banned of [
        "innerHTML",
        "outerHTML",
        "insertAdjacentHTML",
        "confirm(",
        "alert(",
        "console.",
        "localStorage",
    ])
        expect({ banned, used: js.includes(banned) }).toEqual({
            banned,
            used: false,
        });
});

test("Chinese landing examples translate the dialogue and preserve card and speaker identifiers", () => {
    const en = INDEX.en!;
    const zh = INDEX.zh!;
    expect(zh.hero.chat.exchanges.map((e) => [e.card, e.meal?.type])).toEqual(
        en.hero.chat.exchanges.map((e) => [e.card, e.meal?.type]),
    );
    for (const [i, slide] of zh.examples.slides.entries()) {
        const source = en.examples.slides[i]!;
        expect(slide.id).toBe(source.id);
        expect(slide.title).toMatch(/\p{Script=Han}/u);
        expect(slide.messages.map((m) => m.from)).toEqual(
            source.messages.map((m) => m.from),
        );
        expect(slide.messages.some((m) => /\p{Script=Han}/u.test(m.text))).toBe(
            true,
        );
    }
});
