// Behaviour tests for the shared macro-panel partial and for the import
// widget's alcohol gate.
//
// Widget code is inline template JS, so it has no import surface: `macros.js` is
// evaluated here the way the assembler splices it into a page — with the fmt/esc
// helpers each template supplies — and the caption strings are asserted against
// real values. Without this the wording is pinned by nothing at all.
import { test, expect } from "bun:test";
import { WIDGET_STRINGS, WIDGET_STRINGS_EN } from "../../src/copy/widgets";
import { NO_META_CASES, NO_META_GOLDEN } from "./macros.golden";

const SRC = "./public/widgets/src";

// The same fmt/esc every template defines before including macros.js.
function fmt(n: number, decimals?: number) {
    if (n == null || isNaN(n)) return "0";
    const r = decimals ? n.toFixed(decimals) : Math.round(n);
    return Number(r).toLocaleString();
}
// The same escaping every template's esc() applies to text it inserts.
const esc = (s: unknown) =>
    String(s).replace(
        /[&<>"]/g,
        (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!,
    );

type Bits = { goalLine: string; over: boolean; pct: number | null };
type Macro = { key: string; direction?: string };
type Vals = Record<string, number | null>;
type AddedSugar = {
    v: 1;
    goal: number | null;
    days?: Record<string, number | null>;
    meals?: Record<string, number | null>;
    contributors?: number;
    extra?: unknown;
};
type ExtraRows = Record<string, unknown[]> | null;
type MealItemsPayload = { v: 1; meals: unknown[] };
const macrosApi = await (async () => {
    // shared/i18n.js before shared/macros.js, exactly as every template
    // orders its includes — macros.js reads T/tpl/plural from it. Only the
    // "en" dictionary is wired in (WIDGET_STRINGS = { en: ... }): these
    // tests assert English wording, and macroLabel()/T.macros.* fall back to
    // English by construction whenever a locale is missing.
    const i18nSrc = await Bun.file(`${SRC}/shared/i18n.js`).text();
    const macrosSrc = await Bun.file(`${SRC}/shared/macros.js`).text();
    // `document`/`window` are left undefined so the partial's delegated event
    // wiring (guarded by `typeof document`) stays out of the way.
    const factory = new Function(
        "fmt",
        "esc",
        "WIDGET_STRINGS",
        `${i18nSrc}\n${macrosSrc}\nreturn { macroBits, MACROS, macroPanel, macroLimit, macroCtxOf, dayHasData, mealList, addedSugarPayload, addedSugarFor, withAddedSugar, withAddedSugarContributors, mealItemsPayload, withMealItems, saturatedFatPayload, withSaturatedFat, nutrientSourcesPayload, withNutrientSources, sourceToggle, mealRowToggle };`,
    );
    return factory(fmt, esc, { en: WIDGET_STRINGS_EN }) as {
        sourceToggle: (btn: unknown) => void;
        mealRowToggle: (btn: unknown) => void;
        macroBits: (
            m: Macro,
            vals: Record<string, number>,
            goal: Record<string, number> | null,
            wording?: { under?: string; over?: string },
        ) => Bits;
        MACROS: Macro[];
        macroPanel: (
            vals: Vals,
            goal?: Vals | null,
            wording?: { under?: string; over?: string },
            meals?: unknown[],
            opts?: {
                drinkUnit?: string;
                bounded?: boolean;
                contributors?: Record<string, number | null> | null;
                mealTotal?: number | null;
                extraRows?: ExtraRows;
            },
        ) => string;
        macroLimit: (m: Macro, ctx: unknown, interactive?: boolean) => string;
        macroCtxOf: (
            vals: Vals,
            goal?: Vals | null,
            wording?: unknown,
            meals?: unknown[],
            opts?: {
                drinkUnit?: string;
                bounded?: boolean;
                contributors?: Record<string, number | null> | null;
                mealTotal?: number | null;
                extraRows?: ExtraRows;
            },
        ) => unknown;
        dayHasData: (day: Vals) => boolean;
        mealList: (m: Macro, meals: unknown[], ctx?: unknown) => string;
        addedSugarPayload: (raw: unknown) => AddedSugar | null;
        addedSugarFor: (
            as: AddedSugar | null,
            dates: string[],
        ) => number | undefined;
        withAddedSugar: (
            as: AddedSugar | null,
            value: number | undefined,
            vals: Vals,
            goal: Vals | null,
            meals: unknown[] | null,
        ) => {
            vals: Vals;
            goal: Vals | null;
            meals: unknown[] | null;
            extraRows: ExtraRows;
        };
        withAddedSugarContributors: (
            as: AddedSugar | null,
            contributors: Record<string, number | null> | null,
        ) => Record<string, number | null> | null;
        mealItemsPayload: (raw: unknown) => MealItemsPayload | null;
        withMealItems: (
            payload: MealItemsPayload | null,
            meals: unknown,
        ) => unknown;
        saturatedFatPayload: (raw: unknown) => unknown;
        withSaturatedFat: (
            raw: unknown,
            dates: string[],
            vals: Vals,
            goal: Vals | null,
            meals: unknown[] | null,
        ) => { vals: Vals; goal: Vals | null; meals: unknown[] | null };
    };
})();

const macroOf = (key: string) => {
    const m = macrosApi.MACROS.find((x) => x.key === key);
    if (!m) throw new Error(`no MACROS entry for ${key}`);
    return m;
};
const line = (
    key: string,
    val: number,
    target: number | null,
    wording?: { under?: string; over?: string },
) =>
    macrosApi.macroBits(
        macroOf(key),
        { [key]: val },
        target === null ? null : { [key]: target },
        wording,
    ).goalLine;

test("Chinese macro captions put the comparison before the amount", async () => {
    const i18n = await Bun.file(`${SRC}/shared/i18n.js`).text();
    const macros = await Bun.file(`${SRC}/shared/macros.js`).text();
    const bits = new Function(
        "fmt",
        "esc",
        "WIDGET_STRINGS",
        `${i18n}\n${macros}\nsetLocale("zh"); return macroBits;`,
    )(fmt, esc, WIDGET_STRINGS) as typeof macrosApi.macroBits;
    const caption = (key: string, value: number) =>
        bits(macroOf(key), { [key]: value }, { [key]: 20 }).goalLine;
    expect(caption("sugar_g", 5)).toBe("上限 20 g · 低于上限 15 g");
    expect(caption("sugar_g", 20)).toBe("上限 20 g · 已达上限");
    expect(caption("sugar_g", 25)).toBe("上限 20 g · 超出 5 g");
    expect(caption("protein_g", 5)).toBe("目标 20 g · 剩余 15 g");
});

// A ceiling is a limit to stay under, never a budget with something "left" in
// it — the wording a user trying to drink less reads as permission, and which
// says nothing at all averaged over a week.
test("a ceiling under its limit reads as being under it, not as budget left", () => {
    expect(line("alcohol_g", 0, 20)).toBe("limit 20 g · 20 g under");
    expect(line("sugar_g", 31.9, 45)).toBe("limit 45 g · 13.1 g under");
    expect(line("alcohol_g", 0, 20)).not.toContain("left");
});

test("a ceiling exceeded reads as over, and is flagged", () => {
    expect(line("sugar_g", 58.1, 45)).toBe("limit 45 g · 13.1 g over");
    expect(
        macrosApi.macroBits(
            macroOf("sugar_g"),
            { sugar_g: 58.1 },
            { sugar_g: 45 },
        ).over,
    ).toBe(true);
});

test("exactly at a ceiling is its own state, not '0 g under'", () => {
    expect(line("alcohol_g", 20, 20)).toBe("limit 20 g · at limit");
});

// The most likely alcohol limit there is. A floor of 0 stays meaningless.
test("a ceiling target of 0 is a real limit", () => {
    expect(line("alcohol_g", 0, 0)).toBe("limit 0 g · at limit");
    expect(line("alcohol_g", 5.2, 0)).toBe("limit 0 g · 5.2 g over");
    const b = macrosApi.macroBits(
        macroOf("alcohol_g"),
        { alcohol_g: 5.2 },
        { alcohol_g: 0 },
    );
    expect(b.over).toBe(true);
    // Percent of zero must not reach the caption as Infinity/NaN.
    expect(Number.isFinite(b.pct)).toBe(true);
});

test("a floor target of 0 is still no goal", () => {
    expect(line("protein_g", 40, 0)).toBe("no goal set");
    expect(line("protein_g", 40, null)).toBe("no goal set");
});

// Floors keep the wording they always had, including the caller override that
// trends uses for its averages.
test("floors are unchanged, and only floors take the wording override", () => {
    expect(line("protein_g", 145, 160)).toBe("of 160 g · 15 g left");
    expect(line("protein_g", 175, 160)).toBe("of 160 g · 15 g over");
    expect(line("protein_g", 145, 160, { under: "under" })).toBe(
        "of 160 g · 15 g under",
    );
    // A ceiling ignores it: "left" must not be reachable through the override.
    expect(line("sugar_g", 31.9, 45, { under: "left" })).toBe(
        "limit 45 g · 13.1 g under",
    );
});

// ---- interactive tiles: the accessible name -------------------------------
//
// `role="button"` makes a tile's children presentational, so the ring's own
// aria-label, the macro name and the goal caption all vanish from the
// accessibility tree. A tile that discloses something must therefore carry its
// value and goal state in its OWN name, or a screen-reader user hears the
// action and no numbers at all — while the static tile next to it reads them
// out in full. Verified against a real a11y-tree snapshot; pinned here.
const VALS = {
    calories: 2035,
    protein_g: 148,
    carbs_g: 205,
    fat_g: 74,
    fiber_g: 26.4,
    sugar_g: 58.2,
    alcohol_g: 12.5,
    caffeine_mg: 185,
    water_ml: 2100,
};
const GOALS = {
    calories: 2200,
    protein_g: 160,
    carbs_g: 220,
    fat_g: 70,
    fiber_g: 30,
    sugar_g: 45,
    alcohol_g: 20,
    caffeine_mg: 400,
    water_ml: 2500,
};
// Two meals carrying every metric the strip shows — except alcohol, which both
// record as a real 0. That is not padding: it makes this fixture cover both
// halves of the per-tile gate at once, since a tile is a button only when some
// meal actually contributed to it.
const MEALS = [
    {
        description: "Porridge",
        meal_type: "breakfast",
        calories: 400,
        protein_g: 12,
        carbs_g: 60,
        fat_g: 8,
        fiber_g: 9.4,
        sugar_g: 12.2,
        alcohol_g: 0,
        caffeine_mg: null,
    },
    {
        description: "Flat white",
        meal_type: "snack",
        calories: 120,
        protein_g: 6,
        carbs_g: 9,
        fat_g: 6,
        fiber_g: 0,
        sugar_g: 8.1,
        alcohol_g: 0,
        caffeine_mg: 185,
    },
];

// The same meals with added sugar merged in, as withAddedSugar does from
// `_meta`: the porridge's maple syrup, nothing added to the flat white.
const MEALS_ADDED = [
    { ...MEALS[0], added_sugar_g: 6.2 },
    { ...MEALS[1], added_sugar_g: 0 },
];

// Every tile that is a button, by macro key → its accessible name.
function tileLabels(html: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const m of html.matchAll(
        /data-macro="([^"]+)"[^>]*aria-label="([^"]*)"/g,
    ))
        out[m[1]!] = m[2]!;
    return out;
}

test("an interactive tile names its value and goal state, then the action", () => {
    const labels = tileLabels(
        macrosApi.macroPanel(VALS, GOALS, undefined, MEALS),
    );
    expect(labels.calories).toBe(
        "Calories 2,035 kcal, of 2,200 kcal, 165 kcal left. Show the meals that contributed.",
    );
    expect(labels.carbs_g).toBe(
        "Carbs 205 g, of 220 g, 15 g left. Show the meals that contributed.",
    );
    // A limit cell is a button on the same terms as a macro bar — every metric
    // on the strip is in MEAL_BREAKDOWN_ITEM, so "tap a metric" means any of
    // them. Its name carries the ceiling and the distance to it.
    expect(labels.sugar_g).toBe(
        "Sugar 58.2 g, limit 45 g, 13.2 g over. Show the meals that contributed.",
    );
    expect(labels.caffeine_mg).toBe(
        "Caffeine 185 mg, limit 400 mg, 215 mg under. Show the meals that contributed.",
    );
    // Alcohol is the exception, and not by type: both meals recorded a real 0,
    // so there is nothing behind that cell and it stays the static cell it
    // always was rather than a button onto an empty list.
    expect(Object.keys(labels).sort()).toEqual([
        "caffeine_mg",
        "calories",
        "carbs_g",
        "fat_g",
        "fiber_g",
        "protein_g",
        "sugar_g",
    ]);
});

// The gate is per tile, not per strip: the same panel can hold a button and a
// static cell of the same kind, decided only by whether a meal contributed.
test("a limit cell is a button only when meals are behind it", () => {
    const withAlcohol = [
        { ...MEALS[0], description: "Pinot", alcohol_g: 12.5 },
    ];
    expect(
        tileLabels(macrosApi.macroPanel(VALS, GOALS, undefined, withAlcohol))
            .alcohol_g,
    ).toBe(
        "Alcohol 12.5 g, limit 20 g, 7.5 g under. Show the meals that contributed.",
    );
    // …and a metric no meal touched is not tappable even though its cell is on
    // screen: a recorded 0 earns alcohol and caffeine a cell (that is the whole
    // point of their null signal), but never a button onto nothing.
    const zeroed = { ...VALS, alcohol_g: 0, caffeine_mg: 0 };
    const html = macrosApi.macroPanel(zeroed, GOALS, undefined, [
        { ...MEALS[0], alcohol_g: 0, caffeine_mg: 0 },
    ]);
    expect(html).toContain("none logged");
    expect(tileLabels(html).alcohol_g).toBeUndefined();
    expect(tileLabels(html).caffeine_mg).toBeUndefined();
});

// A single meal contributes a fraction of the day, so the breakdown needs a
// finer figure than the strip above it — but only where the unit has one. Both
// halves matter: without the tenth a 12.2 g and an 8.1 g meal sort into an
// order the list does not explain, and with it caffeine reads "185.0 mg".
test("the breakdown gives grams a tenth and keeps whole units whole", () => {
    const list = (key: string, meals: unknown[] = MEALS) =>
        macrosApi.mealList(macroOf(key), meals);
    const val = (key: string, v: number) =>
        list(key, [{ description: "One meal", [key]: v }]);
    // Grams to a tenth, whatever the strip above rounds them to: the macro
    // bars show whole grams, the limits row a tenth, and the breakdown under
    // both is at meal scale.
    expect(val("protein_g", 42.4)).toContain(
        '42.4<span class="md-unit">g</span>',
    );
    expect(val("sugar_g", 12.24)).toContain(
        '12.2<span class="md-unit">g</span>',
    );
    // Whole units stay whole — kcal, and the milligrams the payload happens to
    // round to a tenth.
    expect(val("caffeine_mg", 185.4)).toContain(
        '185<span class="md-unit">mg</span>',
    );
    expect(val("calories", 400)).toContain(
        '400<span class="md-unit">kcal</span>',
    );
    // Sorted largest-first, and a meal that contributed none of the metric is
    // left out entirely rather than listed as a 0.
    expect(list("caffeine_mg")).toContain("Flat white");
    expect(list("caffeine_mg")).not.toContain("Porridge");
});

// The "N more" line under a capped (8-row) breakdown. nutrition-summary's
// meals are trimmed server-side to each metric's top 8, so its true counts
// travel in the tool result's `_meta`; when a host drops that, the rows past 8
// are only those some other metric kept, and the line must not state a number
// it cannot know. Every other caller's rows are complete and exact.
test("the breakdown's 'N more' line is exact when it can be and a lower bound when not", () => {
    const eleven = Array.from({ length: 11 }, (_, i) => ({
        description: `Meal ${i + 1}`,
        calories: 100 + i,
    }));
    const five = eleven.slice(0, 5);
    const ctx = (opts: Parameters<typeof macrosApi.macroCtxOf>[4]) =>
        macrosApi.macroCtxOf(VALS, GOALS, undefined, eleven, opts);
    const cal = macroOf("calories");
    // A true count: exact, against the count rather than the rows.
    expect(
        macrosApi.mealList(
            cal,
            eleven,
            ctx({ bounded: true, contributors: { calories: 14 } }),
        ),
    ).toContain("+ 6 smaller meals");
    // Bounded, no count, past the cap: a lower bound.
    const noMeta = macrosApi.mealList(cal, eleven, ctx({ bounded: true }));
    expect(noMeta).toContain("+ 3 or more smaller meals");
    // A null count (alcohol with tracking off) is "no count", never 0.
    expect(
        macrosApi.mealList(
            cal,
            eleven,
            ctx({ bounded: true, contributors: { calories: null } }),
        ),
    ).toContain("+ 3 or more smaller meals");
    // Complete rows (every other widget): exact, from the rows.
    const complete = macrosApi.mealList(cal, eleven, ctx({}));
    expect(complete).toContain("+ 3 smaller meals");
    expect(complete).not.toContain("or more");
    // Bounded but within the cap: nothing past it to hint at.
    expect(macrosApi.mealList(cal, five, ctx({ bounded: true }))).not.toContain(
        "md-more",
    );
});

// The commonest trim: one set of big meals leads every metric, so the server's
// union is exactly those 8 and every metric has exactly CAP rows. Without the
// _meta count nothing proves a meal is missing — or that none is — so the line
// must neither vanish (an implied complete list) nor state a number.
test("a bounded list of exactly 8 rows says 'possibly more' unless the window proves it complete", () => {
    const eight = Array.from({ length: 8 }, (_, i) => ({
        description: `Meal ${i + 1}`,
        calories: 900 - i * 10,
    }));
    const cal = macroOf("calories");
    const list = (opts: Parameters<typeof macrosApi.macroCtxOf>[4]) =>
        macrosApi.mealList(
            cal,
            eight,
            macrosApi.macroCtxOf(VALS, GOALS, undefined, eight, opts),
        );
    // 12 meals in the window, 8 listed, no count: possibly more, no number.
    const trimmed = list({ bounded: true, mealTotal: 12 });
    expect(trimmed).toContain("+ possibly more smaller meals");
    expect(trimmed).not.toMatch(/\+ \d/);
    // Window total unknown: the same.
    expect(list({ bounded: true })).toContain("+ possibly more smaller meals");
    // The true count still wins: 12 contributors, 8 shown.
    expect(
        list({ bounded: true, mealTotal: 12, contributors: { calories: 12 } }),
    ).toContain("+ 4 smaller meals");
    // Every meal of the window arrived: the list is complete, no line.
    expect(list({ bounded: true, mealTotal: 8 })).not.toContain("md-more");
    // Not bounded (every other widget): complete, no line.
    expect(list({})).not.toContain("md-more");
});

// A bounded list the server did not actually trim (every meal made some
// metric's top 8) is complete, so its rows count exactly even without _meta.
test("a bounded list whose window total arrived in full counts exactly", () => {
    const eleven = Array.from({ length: 11 }, (_, i) => ({
        description: `Meal ${i + 1}`,
        calories: 100 + i,
    }));
    const out = macrosApi.mealList(
        macroOf("calories"),
        eleven,
        macrosApi.macroCtxOf(VALS, GOALS, undefined, eleven, {
            bounded: true,
            mealTotal: 11,
        }),
    );
    expect(out).toContain("+ 3 smaller meals");
    expect(out).not.toContain("or more");
});

// Polish and Ukrainian put 2–4 in the "few" category, which the 5+ "other"
// genitive gets wrong ("3 mniejszych posiłków"); 2–4 is also the likeliest
// range for the "N more meals" line.
test("the 'N more meals' lines use the 'few' form in Polish and Ukrainian", async () => {
    const i18nSrc = await Bun.file(`${SRC}/shared/i18n.js`).text();
    const api = new Function(
        "WIDGET_STRINGS",
        `${i18nSrc}\nreturn { setLocale, plural, t: () => T };`,
    )(WIDGET_STRINGS) as {
        setLocale: (l: string) => void;
        plural: (forms: unknown, n: number) => string;
        t: () => typeof WIDGET_STRINGS_EN;
    };
    api.setLocale("pl");
    const pl = api.t().macros;
    expect(api.plural(pl.moreMeals, 1)).toBe("+ 1 mniejszy posiłek");
    expect(api.plural(pl.moreMeals, 3)).toBe("+ 3 mniejsze posiłki");
    expect(api.plural(pl.moreMeals, 5)).toBe("+ 5 mniejszych posiłków");
    expect(api.plural(pl.moreMealsAtLeast, 3)).toBe(
        "+ co najmniej 3 mniejsze posiłki",
    );
    api.setLocale("uk");
    const uk = api.t().macros;
    expect(api.plural(uk.moreMeals, 3)).toBe("+ ще 3 менші страви");
    expect(api.plural(uk.moreMeals, 5)).toBe("+ ще 5 менших страв");
    expect(api.plural(uk.moreMealsAtLeast, 3)).toBe(
        "+ ще щонайменше 3 менші страви",
    );
});

// Hover and a cursor are the whole affordance on a pointer device, and a
// phone has neither — the tappable tiles are the same shape as the static
// limit cells beside them. Without a line saying what a tap does, the
// breakdown is a feature nobody discovers.
test("a strip that discloses something says so; one that does not stays quiet", () => {
    expect(macrosApi.macroPanel(VALS, GOALS, undefined, MEALS)).toContain(
        "Tap a metric for the meals behind it",
    );
    expect(macrosApi.macroPanel(VALS, GOALS)).not.toContain("data-macro-hint");
});

// The strip trends builds. Fiber and sugar used to be reachable only by
// tapping carbs, which made that one tile a button even with no meals behind
// it; they now have cells of their own in the limits row, so a strip built
// without meals discloses nothing and is entirely static.
test("without meals nothing is a button, and fiber and sugar are on show anyway", () => {
    const html = macrosApi.macroPanel(VALS, GOALS);
    expect(tileLabels(html)).toEqual({});
    expect(html).not.toContain("data-macro-panel");
    expect(html).toContain("Fiber");
    expect(html).toContain("Sugar");
});

test("no goal is still a value, not a bare action", () => {
    const labels = tileLabels(
        macrosApi.macroPanel(VALS, null, undefined, MEALS),
    );
    expect(labels.protein_g).toBe(
        "Protein 148 g, no goal set. Show the meals that contributed.",
    );
});

// A regression net over every shape the panel can take: whatever the wording
// ends up being, the number must be in the name.
test("every interactive tile carries its formatted value, and none is spoken as '·'", () => {
    const cases: Array<[Vals, Vals | null, { under?: string } | undefined]> = [
        [VALS, GOALS, undefined],
        [VALS, GOALS, { under: "under" }],
        [VALS, null, undefined],
        [{ ...VALS, fat_g: 0, calories: 4120 }, GOALS, undefined],
        [{ ...VALS, added_sugar_g: 14.3 }, GOALS, undefined],
        [
            { ...VALS, added_sugar_g: 31 },
            { ...GOALS, added_sugar_g: 25 },
            undefined,
        ],
    ];
    for (const [vals, goal, wording] of cases) {
        const labels = tileLabels(
            macrosApi.macroPanel(vals, goal, wording, MEALS_ADDED),
        );
        expect(Object.keys(labels).length).toBeGreaterThan(0);
        if (vals.added_sugar_g != null) {
            expect(labels.added_sugar_g).toBeDefined();
        }
        for (const [key, label] of Object.entries(labels)) {
            const m = macroOf(key) as Macro & {
                label: string;
                unit: string;
                decimals: number;
            };
            // At the tile's own precision, so the spoken value reads exactly
            // as the one on screen — a tenth for the limits row, whole for
            // calories, the macro bars and caffeine's milligrams.
            expect(
                label.startsWith(
                    `${m.label} ${fmt(vals[key]!, m.decimals)} ${m.unit},`,
                ),
            ).toBe(true);
            // "·" is decoration a screen reader either skips or calls
            // "middle dot"; the spoken name separates with a comma.
            expect(label).not.toContain("·");
        }
    }
});

// The static tiles are the reason the button ones needed fixing — they were
// always readable, and must stay that way.
test("a static tile keeps its label, figure and goal caption exposed", () => {
    const html = macrosApi.macroPanel(VALS, GOALS);
    expect(html).toContain('aria-label="Calories 2,035 kcal"');
    expect(html).toContain(
        '148<span class="msub">/160<span class="munit"> g</span></span>',
    );
    expect(html).toContain("12 g left");
    // …and is not a button, so those children are not presentational.
    expect(html).not.toContain('data-macro="protein_g"');
});

// ---- no goal, and the goal of 0 that means the same thing ------------------
//
// A strip with no goals is a real state (get_goal_progress, get_trends and
// get_nutrition_summary all send `goals: null`), and it has to SAY so — a bare
// figure beside an empty ring reads as a widget that failed to load. The
// calorie block has exactly one slot for it.
test("with no goals every tile says so, calorie block included", () => {
    const html = macrosApi.macroPanel(VALS, null);
    expect(html).toContain('<div class="cal-left">no goal set</div>');
    expect(html).not.toContain("cal-goal");
    // …and the macro captions opt out of the phone layout's caption hiding,
    // because there is no "148/160" to imply the goal instead.
    expect(html).toContain('class="mtile nogoal"');
});

// A floor target of 0 is "no goal set" (a 0 g protein goal is meaningless) —
// but set_nutrition_goals stores it happily, so every figure has to agree with
// that caption instead of rendering "/ 0" beside it.
test("a floor goal of 0 never reaches the figure", () => {
    const zeroed = { calories: 0, protein_g: 0, water_ml: 0 };
    const html = macrosApi.macroPanel(VALS, zeroed);
    expect(html).not.toContain("/ 0<");
    expect(html).not.toContain("/0<");
    expect(html).not.toContain("/0.0 L");
    expect(html).toContain("no goal set");
});

// ---- the limits row -------------------------------------------------------
//
// One row, one to four cells, no special cases: alcohol simply is or is not
// among them, and the column count travels with the markup. Once added sugar
// is on show, sugar and added sugar move into a two-column row of their own
// (the sugars row) placed before it, so the limits row never holds five.
const limitKeys = (html: string) =>
    [...html.matchAll(/<span class="mkey">([^<]+)<\/span>/g)]
        .map((m) => m[1]!)
        .slice(3); // the first three are protein / carbs / fat

// The rows of limit cells in order: their class, style and cell names. Each
// row runs to the next one (the last to the end, where no .mkey follows).
const limitRows = (html: string) =>
    html
        .split('<div class="mgrid lim')
        .slice(1)
        .map((seg) => {
            const head = /^([^"]*)" style="([^"]*)"/.exec(seg)!;
            return {
                cls: `mgrid lim${head[1]}`,
                style: head[2]!,
                keys: [
                    ...seg.matchAll(/<span class="mkey">([^<]+)<\/span>/g),
                ].map((k) => k[1]!),
            };
        });

test("the limits row is sugar, alcohol, caffeine, fiber — in that order", () => {
    expect(limitKeys(macrosApi.macroPanel(VALS, GOALS))).toEqual([
        "Sugar",
        "Alcohol",
        "Caffeine",
        "Fiber",
    ]);
});

// The strip reads macro bars → [Sugar, Added sugar] → [Alcohol, Caffeine,
// Fiber] → water: total sugar, then the part of it that was added, side by
// side, before the rest of the limits.
test("with added sugar the sugars row comes first, then alcohol, caffeine, fiber", () => {
    const html = macrosApi.macroPanel({ ...VALS, added_sugar_g: 14.3 }, GOALS);
    expect(limitKeys(html)).toEqual([
        "Sugar",
        "Added sugar",
        "Alcohol",
        "Caffeine",
        "Fiber",
    ]);
    expect(limitRows(html)).toEqual([
        {
            cls: "mgrid lim pair psec",
            style: "--lc:2;--lcw:2",
            keys: ["Sugar", "Added sugar"],
        },
        {
            cls: "mgrid lim n3 psec",
            style: "--lc:3;--lcw:3",
            keys: ["Alcohol", "Caffeine", "Fiber"],
        },
    ]);
    // Both sit before the water line and the hint, after the macro bars.
    expect(html.indexOf("lim pair")).toBeLessThan(html.indexOf("lim n3"));
    expect(html.indexOf("lim n3")).toBeLessThan(html.indexOf("wrow"));
});

// Two columns at every width, whatever the limits row beside it does: the
// sugars row is what lets both full names fit.
test("the sugars row is two columns at every width", () => {
    for (const vals of [
        { ...VALS, added_sugar_g: 14.3 },
        { ...VALS, added_sugar_g: 14.3, alcohol_g: null },
        { ...VALS, added_sugar_g: 14.3, alcohol_g: null, caffeine_mg: null },
    ]) {
        const rows = limitRows(macrosApi.macroPanel(vals, GOALS));
        expect(rows[0]).toMatchObject({
            cls: "mgrid lim pair psec",
            style: "--lc:2;--lcw:2",
            keys: ["Sugar", "Added sugar"],
        });
    }
    // Alcohol off leaves two limits; alcohol and caffeine off, one.
    expect(
        limitRows(
            macrosApi.macroPanel(
                { ...VALS, added_sugar_g: 14.3, alcohol_g: null },
                GOALS,
            ),
        )[1],
    ).toMatchObject({ cls: "mgrid lim n2 psec", style: "--lc:2;--lcw:2" });
});

// Added sugar on show with no sugar cell (a 0 g day with an added-sugar limit
// and no total limit): the sugars row holds added sugar alone, at the same
// half width it has beside sugar.
test("added sugar without a sugar cell is alone in the sugars row, half width", () => {
    const bare = { calories: 500, protein_g: 20, carbs_g: 60, fat_g: 10 };
    const rows = limitRows(
        macrosApi.macroPanel(
            { ...bare, sugar_g: 0, added_sugar_g: 0, fiber_g: 3 },
            { added_sugar_g: 25 },
        ),
    );
    expect(rows).toEqual([
        {
            cls: "mgrid lim pair psec",
            style: "--lc:2;--lcw:2",
            keys: ["Added sugar"],
        },
        { cls: "mgrid lim n1 psec", style: "--lc:1;--lcw:1", keys: ["Fiber"] },
    ]);
});

// Without added sugar on show nothing moves: one limits row, sugar first, and
// no sugars row at all.
test("without added sugar there is no sugars row and sugar stays in the limits row", () => {
    for (const vals of [VALS, { ...VALS, added_sugar_g: undefined }]) {
        const html = macrosApi.macroPanel(vals as Vals, GOALS);
        expect(html).not.toContain("lim pair");
        expect(limitRows(html)).toEqual([
            {
                cls: "mgrid lim n4 psec",
                style: "--lc:2;--lcw:4",
                keys: ["Sugar", "Alcohol", "Caffeine", "Fiber"],
            },
        ]);
    }
});

test("the limits-row layout rules in macros.css", async () => {
    const css = await Bun.file(`${SRC}/shared/macros.css`).text();
    // Never five cells, so no five-cell rule; no short labels to swap in.
    expect(css).not.toContain(".n5");
    expect(css).not.toContain("mkey-short");
    expect(css).not.toContain("mkey-full");
    // No width-bounded rule may change the sugars row's two columns.
    expect(css).not.toMatch(/\.mgrid\.lim\.pair \{\s*grid-template-columns/);
    // In the sugars row a name too long to sit beside its figure pushes the
    // figure onto the next line rather than ellipsising, and the two cells
    // share their row tracks so their bars stay level.
    expect(css).toMatch(/\.mgrid\.lim\.pair \.mtop \{\s*flex-wrap: wrap;/);
    expect(css).toMatch(
        /\.mgrid\.lim\.pair \.mtile \{[^}]*grid-template-rows: subgrid;/,
    );
    // Below 360px every limits row is two columns.
    expect(css).toMatch(
        /@media \(max-width: 359px\) \{\s*\.mgrid\.lim \{\s*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/,
    );
});

// The full name is the only name: no abbreviation, in markup or in the
// accessible name.
test("added sugar is always named in full", () => {
    const html = macrosApi.macroPanel({ ...VALS, added_sugar_g: 14.3 }, GOALS);
    expect(html).toContain('<span class="mkey">Added sugar</span>');
    expect(html).not.toContain("mkey-");
    const tiles = tileLabels(
        macrosApi.macroPanel(
            { ...VALS, added_sugar_g: 6.2 },
            { ...GOALS, added_sugar_g: 25 },
            undefined,
            MEALS_ADDED,
        ),
    );
    expect(tiles.added_sugar_g).toBe(
        "Added sugar 6.2 g, limit 25 g, 18.8 g under. Show the meals that contributed.",
    );
});

test("every locale names added sugar", () => {
    for (const [loc, strings] of Object.entries(WIDGET_STRINGS)) {
        expect(strings.macros.labels.added_sugar_g, loc).toBeTruthy();
    }
});

test("alcohol tracking off drops its cell and the row stays three-up", () => {
    const html = macrosApi.macroPanel({ ...VALS, alcohol_g: null }, GOALS);
    expect(limitKeys(html)).toEqual(["Sugar", "Caffeine", "Fiber"]);
    expect(html).toContain("--lc:3;--lcw:3");
    // Four cells do not fit across a phone, so they become a 2×2 there and
    // stay one row from 560px up.
    expect(macrosApi.macroPanel(VALS, GOALS)).toContain("--lc:2;--lcw:4");
});

// Grams of ethanol mean nothing to most people; the caption leads with the
// count the server quotes in its own text.
test("alcohol's caption leads with the drink count, in the user's unit", () => {
    expect(macrosApi.macroPanel(VALS, GOALS)).toContain(
        "0.9 US drinks · limit 20 g",
    );
    expect(
        macrosApi.macroPanel(VALS, GOALS, undefined, undefined, {
            drinkUnit: "uk",
        }),
    ).toContain("1.6 UK units · limit 20 g");
});

// A limit cell's caption is the limit itself; the distance to it joins only
// when that is the thing to act on. Under a limit the distance is noise in a
// cell this size — but a breach earns its space, and "at limit" is a state the
// --over colour cannot express (`over` is pct > 100, so exactly at a ceiling
// would otherwise look comfortably under it).
test("a breached or exactly-met limit says by how much; an unbreached one does not", () => {
    const cap = (vals: Vals, goal: Vals | null) => {
        const m = /<div class="mcap">([^<]*)<\/div>/.exec(
            macrosApi.macroLimit(
                macroOf("sugar_g"),
                macrosApi.macroCtxOf(vals, goal),
            ),
        );
        return m?.[1] ?? "";
    };
    expect(cap({ sugar_g: 31.9 }, { sugar_g: 45 })).toBe("limit 45 g");
    expect(cap({ sugar_g: 58.1 }, { sugar_g: 45 })).toBe(
        "limit 45 g · 13.1 g over",
    );
    expect(cap({ sugar_g: 45 }, { sugar_g: 45 })).toBe("limit 45 g · at limit");
    expect(cap({ sugar_g: 31.9 }, null)).toBe("no goal set");
});

// TOTALS_ITEM types fiber_g and sugar_g as plain numbers, so a day that
// predates the column is indistinguishable from a genuine zero — the cell has
// to be earned by a value or by a goal of the user's own. Alcohol and caffeine
// carry a real null for that, so their recorded 0 always shows.
test("fiber and sugar earn a cell with data or a goal; alcohol's 0 always shows", () => {
    const bare = { calories: 500, protein_g: 20, carbs_g: 60, fat_g: 10 };
    expect(
        limitKeys(macrosApi.macroPanel({ ...bare, fiber_g: 0 }, null)),
    ).toEqual([]);
    expect(
        limitKeys(
            macrosApi.macroPanel({ ...bare, fiber_g: 0 }, { fiber_g: 30 }),
        ),
    ).toEqual(["Fiber"]);
    expect(
        limitKeys(macrosApi.macroPanel({ ...bare, fiber_g: 4.2 }, null)),
    ).toEqual(["Fiber"]);
    expect(
        limitKeys(macrosApi.macroPanel({ ...bare, alcohol_g: 0 }, null)),
    ).toEqual(["Alcohol"]);
});

// Added sugar is "data" like sugar, but it reaches the strip only through
// `_meta`: undefined (no `_meta`, or a day that did not record it) is no cell
// without a limit; a recorded value, 0 included, always shows (`zeroIsValue`);
// 0 is a real ceiling.
test("added sugar earns a cell with a value or a limit, never without `_meta`", () => {
    const bare = { calories: 500, protein_g: 20, carbs_g: 60, fat_g: 10 };
    // A limit with no value is a "not recorded" cell (see the tests below);
    // neither a limit nor a value is no cell at all.
    expect(
        limitKeys(macrosApi.macroPanel(bare, { added_sugar_g: 25 })),
    ).toEqual(["Added sugar"]);
    expect(limitKeys(macrosApi.macroPanel(bare, null))).toEqual([]);
    expect(
        limitKeys(macrosApi.macroPanel({ ...bare, added_sugar_g: 0 }, null)),
    ).toEqual(["Added sugar"]);
    expect(
        limitKeys(
            macrosApi.macroPanel(
                { ...bare, added_sugar_g: 0 },
                { added_sugar_g: 25 },
            ),
        ),
    ).toEqual(["Added sugar"]);
    expect(
        limitKeys(macrosApi.macroPanel({ ...bare, added_sugar_g: 3.5 }, null)),
    ).toEqual(["Added sugar"]);
    expect(line("added_sugar_g", 6, 0)).toBe("limit 0 g · 6 g over");
    expect(line("added_sugar_g", 35.2, 25)).toBe("limit 25 g · 10.2 g over");
});

// ---- added sugar from `_meta` ---------------------------------------------
//
// The acceptance day: two bananas (no added sugar, ~29 g natural) and a 330 ml
// cola (35 g, all added), with a 25 g added-sugar limit and no total limit.
const AS_DAY: AddedSugar = {
    v: 1,
    goal: 25,
    days: { "2026-10-04": 35 },
    meals: { b1: 0, b2: 0, cola: 35 },
};
const DAY_VALS = {
    calories: 350,
    protein_g: 2.6,
    carbs_g: 90,
    fat_g: 0.8,
    fiber_g: 6.2,
    sugar_g: 63.9,
    alcohol_g: null,
    caffeine_mg: 32,
    water_ml: 0,
};
const DAY_GOALS = {
    calories: 2000,
    protein_g: null,
    carbs_g: null,
    fat_g: null,
    fiber_g: null,
    sugar_g: null,
    alcohol_g: null,
    caffeine_mg: null,
    water_ml: null,
};
const DAY_MEALS = [
    { description: "Banana", meal_type: "snack", sugar_g: 14.4, calories: 105 },
    { description: "Banana", meal_type: "snack", sugar_g: 14.4, calories: 105 },
    { description: "Cola", meal_type: "snack", sugar_g: 35.1, calories: 140 },
];

test("without the added-sugar `_meta` the strip is exactly today's", () => {
    for (const raw of [undefined, null, {}, { v: 2, goal: 25 }, "x"]) {
        const as = macrosApi.addedSugarPayload(raw);
        expect(as).toBeNull();
        const m = macrosApi.withAddedSugar(
            as,
            macrosApi.addedSugarFor(as, ["2026-10-04"]),
            VALS,
            GOALS,
            MEALS,
        );
        expect(m.vals).toBe(VALS);
        expect(m.goal).toBe(GOALS);
        expect(m.meals).toBe(MEALS);
        expect(macrosApi.macroPanel(m.vals, m.goal, undefined, m.meals)).toBe(
            macrosApi.macroPanel(VALS, GOALS, undefined, MEALS),
        );
    }
});

// The test above shows `withAddedSugar` is a pass-through without `_meta`; it
// compares the new code with itself, so it cannot show that the strip is what
// it was before added sugar existed. This does: every case is checked against
// the markup the pre-change shared/macros.js rendered (macros.golden.ts).
test("without `_meta` the strip is byte for byte the pre-added-sugar markup", () => {
    expect(Object.keys(NO_META_CASES).sort()).toEqual(
        Object.keys(NO_META_GOLDEN).sort(),
    );
    for (const [name, c] of Object.entries(NO_META_CASES)) {
        const as = macrosApi.addedSugarPayload(undefined);
        const m = macrosApi.withAddedSugar(
            as,
            macrosApi.addedSugarFor(as, ["2026-10-04"]),
            c.vals,
            c.goal ?? null,
            // undefined passes straight through, as it does from a template
            c.meals as unknown[] | null,
        );
        const html = macrosApi.macroPanel(
            m.vals,
            m.goal,
            c.wording,
            m.meals,
            c.opts as Parameters<typeof macrosApi.macroPanel>[4],
        );
        expect({ name, html }).toEqual({ name, html: NO_META_GOLDEN[name]! });
    }
});

test("the bananas-and-cola day shows added sugar over its limit beside an unlimited total", () => {
    const as = macrosApi.addedSugarPayload(AS_DAY);
    const m = macrosApi.withAddedSugar(
        as,
        macrosApi.addedSugarFor(as, ["2026-10-04"]),
        DAY_VALS,
        DAY_GOALS,
        DAY_MEALS,
    );
    expect(m.vals.added_sugar_g).toBe(35);
    expect(m.goal?.added_sugar_g).toBe(25);
    const html = macrosApi.macroPanel(m.vals, m.goal, undefined, m.meals);
    expect(limitKeys(html)).toEqual([
        "Sugar",
        "Added sugar",
        "Caffeine",
        "Fiber",
    ]);
    const labels = tileLabels(html);
    expect(labels.added_sugar_g).toBe(
        "Added sugar 35 g, limit 25 g, 10 g over. Show the meals that contributed.",
    );
    expect(labels.sugar_g).toBe(
        "Sugar 63.9 g, no goal set. Show the meals that contributed.",
    );
    // With the old 25 g total limit set as well, both cells judge their own.
    const both = tileLabels(
        macrosApi.macroPanel(
            m.vals,
            { ...m.goal, sugar_g: 25 },
            undefined,
            m.meals,
        ),
    );
    expect(both.sugar_g).toContain("limit 25 g, 38.9 g over");
    expect(both.added_sugar_g).toContain("limit 25 g, 10 g over");
});

// ---- added sugar not recorded, and a recorded 0 ---------------------------
//
// The ChatGPT cola: 330 ml logged with sugar_g 35 and no added_sugar_g, against
// a 29 g added-sugar limit. The day's added-sugar figure is null ("not
// recorded"), so `_meta` carries the limit and no value.
const COLA_AS: AddedSugar = {
    v: 1,
    goal: 29,
    days: { "2026-10-04": null },
    meals: { cola: null },
};
const COLA_VALS = {
    calories: 139,
    protein_g: 0,
    carbs_g: 35,
    fat_g: 0,
    fiber_g: 0,
    sugar_g: 35,
    alcohol_g: null,
    caffeine_mg: 32,
    water_ml: 0,
};
const COLA_MEALS = [
    {
        description: "Cola 330 ml",
        meal_type: "snack",
        calories: 139,
        carbs_g: 35,
        sugar_g: 35,
        caffeine_mg: 32,
    },
];
const colaStrip = (as: AddedSugar, goal: Vals | null = DAY_GOALS) => {
    const p = macrosApi.addedSugarPayload(as);
    const m = macrosApi.withAddedSugar(
        p,
        macrosApi.addedSugarFor(p, ["2026-10-04"]),
        COLA_VALS,
        goal,
        COLA_MEALS,
    );
    return macrosApi.macroPanel(m.vals, m.goal, undefined, m.meals);
};
// The one added-sugar tile's markup, from its opening div to the next tile.
const addedSugarTile = (html: string) => {
    const i = html.indexOf('<span class="mkey">Added sugar</span>');
    if (i < 0) return null;
    const start = html.lastIndexOf('<div class="mtile', i);
    const end = html.indexOf('<div class="mtile', i);
    return html.slice(start, end < 0 ? undefined : end);
};

test("a limit with nothing recorded shows the cell as 'not recorded'", () => {
    const html = colaStrip(COLA_AS);
    // The sugars row opens: total sugar beside an added-sugar cell that says
    // it is unknown — never a figure, never "none logged".
    expect(limitKeys(html)).toEqual(["Sugar", "Added sugar", "Caffeine"]);
    expect(limitRows(html)[0]!.keys).toEqual(["Sugar", "Added sugar"]);
    const tile = addedSugarTile(html)!;
    expect(tile).toContain('<span class="mnone">not recorded</span>');
    expect(tile).not.toContain("none logged");
    // An empty bar and the limit alone as the caption — no "29 g under".
    expect(tile).toContain('class="mfill" style="width:0.0%');
    expect(tile).toContain('<div class="mcap">limit 29 g</div>');
    // Nothing behind it: not a button, not focusable, but named in full.
    expect(tile).not.toContain('role="button"');
    expect(tile).not.toContain("data-macro=");
    expect(tile).not.toContain("tabindex");
    expect(tile).toContain(
        'role="group" aria-label="Added sugar, not recorded, limit 29 g"',
    );
    // Total sugar is still its own figure and still tappable.
    expect(tileLabels(html).sugar_g).toBe(
        "Sugar 35 g, no goal set. Show the meals that contributed.",
    );
});

test("a limit of 0 with nothing recorded is still 'not recorded', not 'at limit'", () => {
    const tile = addedSugarTile(colaStrip({ ...COLA_AS, goal: 0 }))!;
    expect(tile).toContain('<span class="mnone">not recorded</span>');
    expect(tile).toContain('<div class="mcap">limit 0 g</div>');
    expect(tile).not.toContain("at limit");
    expect(tile).not.toContain("var(--over)");
});

test("without a limit, nothing recorded keeps the cell hidden as before", () => {
    const html = colaStrip({ ...COLA_AS, goal: null });
    expect(limitKeys(html)).toEqual(["Sugar", "Caffeine"]);
    expect(html).not.toContain("not recorded");
    // …which is exactly the strip without any `_meta`.
    expect(html).toBe(
        macrosApi.macroPanel(COLA_VALS, DAY_GOALS, undefined, COLA_MEALS),
    );
});

test("the summary's sparse days map: a missing date reads as not recorded", () => {
    // get_nutrition_summary keys `days` only for dates with meals or water, and
    // sends {} on its empty-range path with the goal still set. A date absent
    // from the map is the same as a null one.
    for (const days of [{}, { "2026-10-03": null }]) {
        const p = macrosApi.addedSugarPayload({ v: 1, goal: 29, days });
        const value = macrosApi.addedSugarFor(p, ["2026-10-03", "2026-10-04"]);
        expect(value).toBeUndefined();
        const m = macrosApi.withAddedSugar(
            p,
            value,
            COLA_VALS,
            DAY_GOALS,
            null,
        );
        const tile = addedSugarTile(macrosApi.macroPanel(m.vals, m.goal))!;
        expect(tile).toContain('<span class="mnone">not recorded</span>');
        expect(tile).toContain('<div class="mcap">limit 29 g</div>');
    }
});

test("'not recorded' is in every locale and differs from 'none logged'", () => {
    for (const [loc, d] of Object.entries(WIDGET_STRINGS)) {
        const s = (d as typeof WIDGET_STRINGS_EN).macros.notRecorded;
        expect({ loc, ok: typeof s === "string" && s.length > 0 }).toEqual({
            loc,
            ok: true,
        });
        expect({ loc, s }).not.toEqual({
            loc,
            s: (d as typeof WIDGET_STRINGS_EN).macros.noneLogged,
        });
    }
});

test("trends shows 'not recorded' per range, only when no day in it recorded", () => {
    // 30 days; only the oldest one recorded added sugar. The 7- and 14-day
    // ranges hold no recorded day, the 30-day one does.
    const dates = Array.from(
        { length: 30 },
        (_, i) => `2026-09-${String(i + 1).padStart(2, "0")}`,
    );
    const days: Record<string, number | null> = {};
    for (const d of dates) days[d] = null;
    days[dates[0]!] = 12;
    const as = macrosApi.addedSugarPayload({ v: 1, goal: 29, days });
    // As trends.html builds it: avgOf leaves added_sugar_g null.
    const avg = { ...COLA_VALS, added_sugar_g: null };
    const strip = (range: number) => {
        const slice = dates.slice(-range);
        const m = macrosApi.withAddedSugar(
            as,
            macrosApi.addedSugarFor(as, slice),
            avg,
            DAY_GOALS,
            null,
        );
        return addedSugarTile(macrosApi.macroPanel(m.vals, m.goal))!;
    };
    expect(strip(7)).toContain("not recorded");
    expect(strip(14)).toContain("not recorded");
    expect(strip(30)).not.toContain("not recorded");
    expect(strip(30)).toContain(">12</span>");
    // No limit: every range hides the cell, as before.
    const none = macrosApi.addedSugarPayload({ v: 1, goal: null, days });
    const m = macrosApi.withAddedSugar(
        none,
        macrosApi.addedSugarFor(none, dates.slice(-7)),
        avg,
        DAY_GOALS,
        null,
    );
    expect(addedSugarTile(macrosApi.macroPanel(m.vals, m.goal))).toBeNull();
});

test("a recorded 0 g of added sugar reads as 0, every other limit as 'none logged'", () => {
    const zero = colaStrip({
        ...COLA_AS,
        days: { "2026-10-04": 0 },
        meals: { cola: 0 },
    });
    const tile = addedSugarTile(zero)!;
    expect(tile).toContain('<span class="mnum">0</span>');
    expect(tile).toContain('<div class="mcap">limit 29 g</div>');
    expect(tile).not.toContain("none logged");
    expect(tile).not.toContain("not recorded");
    // With no limit the unit rides beside the figure, as for any value.
    const ctx = macrosApi.macroCtxOf({ added_sugar_g: 0 }, null);
    const noGoal = macrosApi.macroLimit(macroOf("added_sugar_g"), ctx);
    expect(noGoal).toContain(
        '<span class="mnum">0<span class="msub"> g</span></span>',
    );
    expect(noGoal).not.toContain("none logged");
    expect(noGoal).not.toContain("not recorded");
    const bare = macrosApi.macroCtxOf(
        { added_sugar_g: 0 },
        { added_sugar_g: null },
    );
    expect(macrosApi.macroLimit(macroOf("added_sugar_g"), bare)).toBe(noGoal);
    // Without a value and without a limit there is still no cell.
    expect(
        macrosApi.macroLimit(
            macroOf("added_sugar_g"),
            macrosApi.macroCtxOf({}, null),
        ),
    ).toBe("");
    // Every other limit cell keeps its words for a 0.
    const others = macrosApi.macroPanel(
        { ...COLA_VALS, sugar_g: 0, fiber_g: 0, caffeine_mg: 0, alcohol_g: 0 },
        { sugar_g: 25, fiber_g: 30, caffeine_mg: 400, alcohol_g: 20 },
    );
    expect(others.match(/none logged/g)?.length).toBe(4);
    expect(others).not.toContain("not recorded");
    // The property, not a key check: the cells whose null means "not recorded"
    // and whose recorded 0 is a figure (added sugar, and the two fats).
    const flagged = (
        macrosApi.MACROS as Array<
            Macro & { zeroIsValue?: boolean; unrecordedWithGoal?: boolean }
        >
    )
        .filter((m) => m.zeroIsValue || m.unrecordedWithGoal)
        .map((m) => m.key);
    expect(flagged).toEqual([
        "saturated_fat_g",
        "trans_fat_g",
        "added_sugar_g",
    ]);
});

test("a recorded 0 against a 0 limit reads as 0 at the limit", () => {
    const tile = addedSugarTile(
        colaStrip({
            ...COLA_AS,
            goal: 0,
            days: { "2026-10-04": 0 },
            meals: { cola: 0 },
        }),
    )!;
    expect(tile).toContain('<span class="mnum">0</span>');
    expect(tile).toContain("limit 0 g · at limit");
});

test("the added-sugar breakdown lists only meals with a value, joined by position", () => {
    const as = macrosApi.addedSugarPayload({
        v: 1,
        goal: 25,
        days: { "2026-10-04": 35 },
        meals: { b1: null, b2: 0, cola: 35 },
    });
    const m = macrosApi.withAddedSugar(as, 35, DAY_VALS, DAY_GOALS, DAY_MEALS);
    const ctx = macrosApi.macroCtxOf(m.vals, m.goal, undefined, m.meals!);
    const list = macrosApi.mealList(macroOf("added_sugar_g"), m.meals!, ctx);
    expect(list).toContain("Cola");
    expect(list).not.toContain("Banana");
    // A count that does not match the rows joins nothing: no tile to open.
    const off = macrosApi.withAddedSugar(
        macrosApi.addedSugarPayload({ v: 1, goal: 25, meals: { cola: 35 } }),
        35,
        DAY_VALS,
        DAY_GOALS,
        DAY_MEALS,
    );
    expect(off.meals).toBe(DAY_MEALS);
    expect(
        tileLabels(
            macrosApi.macroPanel(off.vals, off.goal, undefined, off.meals),
        ).added_sugar_g,
    ).toBeUndefined();
});

test("added sugar averages over the days that recorded it", () => {
    const as = macrosApi.addedSugarPayload({
        v: 1,
        goal: 25,
        days: { a: 10, b: null, c: 30, d: 0 },
    });
    expect(macrosApi.addedSugarFor(as, ["a", "b", "c", "d"])).toBe(40 / 3);
    expect(macrosApi.addedSugarFor(as, ["b"])).toBeUndefined();
    expect(macrosApi.addedSugarFor(as, ["zz"])).toBeUndefined();
    expect(macrosApi.addedSugarFor(null, ["a"])).toBeUndefined();
});

test("the summary's added-sugar count joins the per-metric contributors", () => {
    const as = macrosApi.addedSugarPayload({ ...AS_DAY, contributors: 12 });
    expect(macrosApi.withAddedSugarContributors(as, { calories: 20 })).toEqual({
        calories: 20,
        added_sugar_g: 12,
    });
    expect(macrosApi.withAddedSugarContributors(as, null)).toEqual({
        added_sugar_g: 12,
    });
    const none = { calories: 20 };
    expect(
        macrosApi.withAddedSugarContributors(
            macrosApi.addedSugarPayload(AS_DAY),
            none,
        ),
    ).toBe(none);
});

// get_nutrition_summary's rows are the union of the OTHER metrics' top 8
// (structuredContent is frozen, so added sugar ranks none in), which can drop
// the meal with the most added sugar of all. `_meta.extra` sends those meals;
// they join the added-sugar list only, in ranked position.
const SUMMARY_ROWS = [
    { description: "Granola", date: "2026-10-01", calories: 480, sugar_g: 22 },
    { description: "Pasta", date: "2026-10-02", calories: 720, sugar_g: 9 },
    { description: "Yogurt", date: "2026-10-03", calories: 180, sugar_g: 18 },
];
const SUMMARY_AS = {
    v: 1 as const,
    goal: 25,
    days: { "2026-10-01": 12, "2026-10-02": 30, "2026-10-03": 4 },
    meals: { g: 12, p: null, y: 4 },
    contributors: 5,
    extra: [
        {
            description: "Sweet iced tea",
            meal_type: "snack",
            date: "2026-10-02",
            added_sugar_g: 30,
        },
        {
            description: "Ketchup",
            meal_type: null,
            date: "2026-10-03",
            added_sugar_g: 5,
        },
    ],
};
const SUMMARY_VALS = {
    calories: 1400,
    protein_g: 60,
    carbs_g: 180,
    fat_g: 40,
    fiber_g: 20,
    sugar_g: 49,
    alcohol_g: null,
    caffeine_mg: null,
    water_ml: 0,
};
function summaryStrip(raw: unknown) {
    const as = macrosApi.addedSugarPayload(raw);
    const m = macrosApi.withAddedSugar(
        as,
        macrosApi.addedSugarFor(as, ["2026-10-01", "2026-10-02", "2026-10-03"]),
        SUMMARY_VALS,
        DAY_GOALS,
        SUMMARY_ROWS,
    );
    const opts = {
        bounded: true,
        contributors: macrosApi.withAddedSugarContributors(as, {
            calories: 6,
            sugar_g: 6,
        }),
        extraRows: m.extraRows,
    };
    const ctx = macrosApi.macroCtxOf(m.vals, m.goal, undefined, m.meals!, opts);
    const list = (key: string) =>
        macrosApi.mealList(macroOf(key), m.meals!, ctx);
    return { m, opts, list };
}
const names = (html: string) =>
    [...html.matchAll(/class="md-name">([^<]*)</g)].map((x) => x[1]);

test("the summary's added-sugar list ranks `extra` rows among the kept ones", () => {
    const { list } = summaryStrip(SUMMARY_AS);
    const added = list("added_sugar_g");
    // Ranked by added sugar across both sources; Pasta (null) stays out.
    expect(names(added)).toEqual([
        "Sweet iced tea",
        "Granola",
        "Ketchup",
        "Yogurt",
    ]);
    // An extra row keeps its date tag like any multi-day row.
    expect(added).toContain('class="md-sub">10-02<');
    // "+N more" stays exact: 5 contributors, 4 shown.
    expect(added).toContain("+ 1 smaller meal");
    expect(added).not.toContain("or more");
});

test("`extra` rows never reach another metric's list", () => {
    const { list } = summaryStrip(SUMMARY_AS);
    for (const key of ["sugar_g", "calories"]) {
        const out = list(key);
        expect(out, key).not.toContain("Sweet iced tea");
        expect(out, key).not.toContain("Ketchup");
        expect(names(out), key).toHaveLength(3);
    }
    // And the strip with them differs from the strip without them only in
    // the added-sugar tile (a button either way here): same calorie/sugar
    // tiles, same everything else.
    const { m, opts } = summaryStrip(SUMMARY_AS);
    const withExtra = macrosApi.macroPanel(
        m.vals,
        m.goal,
        undefined,
        m.meals!,
        opts,
    );
    const without = macrosApi.macroPanel(m.vals, m.goal, undefined, m.meals!, {
        ...opts,
        extraRows: null,
    });
    expect(withExtra).toBe(without);
});

test("an added-sugar tile whose only contributors are `extra` rows still opens", () => {
    const { m, opts } = summaryStrip({
        ...SUMMARY_AS,
        meals: { g: 0, p: null, y: 0 },
    });
    const labels = tileLabels(
        macrosApi.macroPanel(m.vals, m.goal, undefined, m.meals!, opts),
    );
    expect(labels.added_sugar_g).toContain("Show the meals that contributed.");
    const noExtra = summaryStrip({
        ...SUMMARY_AS,
        meals: { g: 0, p: null, y: 0 },
        extra: undefined,
    });
    expect(
        tileLabels(
            macrosApi.macroPanel(
                noExtra.m.vals,
                noExtra.m.goal,
                undefined,
                noExtra.m.meals!,
                noExtra.opts,
            ),
        ).added_sugar_g,
    ).toBeUndefined();
});

test("malformed `extra` entries are ignored, and at most 8 are taken", () => {
    const bad = [
        null,
        "x",
        42,
        { description: "No sugar field" },
        { description: "Zero", added_sugar_g: 0 },
        { description: "Negative", added_sugar_g: -3 },
        { description: "NaN", added_sugar_g: Number.NaN },
        { description: "Infinite", added_sugar_g: Infinity },
        { description: "String grams", added_sugar_g: "40" },
        { description: 7, added_sugar_g: 40 },
        { added_sugar_g: 40 },
        {
            description: "Kept row",
            meal_type: 3,
            date: {},
            added_sugar_g: 8,
            calories: 9999,
        },
    ];
    const { m, list } = summaryStrip({ ...SUMMARY_AS, extra: bad });
    const row = (m.extraRows!.added_sugar_g as Record<string, unknown>[])[0];
    expect(m.extraRows!.added_sugar_g).toHaveLength(1);
    // Rebuilt from the four fields alone: a stray calorie figure is dropped,
    // a non-string type or date becomes null.
    expect(row).toEqual({
        description: "Kept row",
        meal_type: null,
        date: null,
        added_sugar_g: 8,
    });
    expect(names(list("added_sugar_g"))).toEqual([
        "Granola",
        "Kept row",
        "Yogurt",
    ]);
    expect(list("calories")).not.toContain("Kept");
    // Not an array at all: nothing.
    for (const extra of [null, "rows", { 0: SUMMARY_AS.extra[0] }, 5]) {
        expect(summaryStrip({ ...SUMMARY_AS, extra }).m.extraRows).toBeNull();
    }
    // Twelve good rows: the first 8, in the order sent.
    const many = Array.from({ length: 12 }, (_, i) => ({
        description: `Drink ${i}`,
        meal_type: null,
        date: null,
        added_sugar_g: 50 - i,
    }));
    const capped = summaryStrip({ ...SUMMARY_AS, extra: many }).m.extraRows!
        .added_sugar_g as { description: string }[];
    expect(capped.map((r) => r.description)).toEqual(
        many.slice(0, 8).map((r) => r.description),
    );
});

test("`extra` is used only when the kept rows joined", () => {
    // as.meals of the wrong length: the join fails, so the extras alone would
    // be a "top" list missing its kept leaders — none are shown.
    const { m } = summaryStrip({ ...SUMMARY_AS, meals: { g: 12 } });
    expect(m.meals).toBe(SUMMARY_ROWS);
    expect(m.extraRows).toBeNull();
});

test("without `extra` every list and strip is exactly as before", () => {
    const { extra: _drop, ...noExtra } = SUMMARY_AS;
    for (const raw of [noExtra, { ...SUMMARY_AS, extra: [] }]) {
        const { m, opts, list } = summaryStrip(raw);
        expect(m.extraRows).toBeNull();
        const { extraRows: _x, ...before } = opts;
        expect(
            macrosApi.macroPanel(m.vals, m.goal, undefined, m.meals!, opts),
        ).toBe(
            macrosApi.macroPanel(m.vals, m.goal, undefined, m.meals!, before),
        );
        for (const key of ["added_sugar_g", "sugar_g", "calories"]) {
            expect(list(key), key).toBe(
                macrosApi.mealList(
                    macroOf(key),
                    m.meals!,
                    macrosApi.macroCtxOf(
                        m.vals,
                        m.goal,
                        undefined,
                        m.meals!,
                        before,
                    ),
                ),
            );
        }
        expect(names(list("added_sugar_g"))).toEqual(["Granola", "Yogurt"]);
    }
});

test("nutrition-summary passes the added-sugar extra rows to the strip", async () => {
    const html = await Bun.file(
        `${SRC}/templates/nutrition-summary.html`,
    ).text();
    expect(html).toContain("extraRows: merged.extraRows");
});

// Every template that draws the strip reads the key itself (a widget cannot
// import src/widgets.ts), so each must spell it exactly. trends no longer
// draws the strip (its own nutrient cards read the series directly); its
// literal is checked below and in src/mcp.test.ts.
test("every macro template reads the added-sugar `_meta` key", async () => {
    for (const t of [
        "nutrition-summary",
        "goal-progress",
        "meal-logged",
        "component-gallery",
    ]) {
        const html = await Bun.file(`${SRC}/templates/${t}.html`).text();
        expect(html, t).toContain('"nutrition-mcp.com/added-sugar"');
        expect(html, t).toContain("withAddedSugar(");
    }
});

test("trends reads the added-sugar, saturated-fat and sodium series itself", async () => {
    const html = await Bun.file(`${SRC}/templates/trends.html`).text();
    expect(html).toContain('"nutrition-mcp.com/added-sugar"');
    expect(html).toContain('"nutrition-mcp.com/saturated-fat"');
    expect(html).toContain('"nutrition-mcp.com/sodium"');
});

test("--added-sugar is defined in every token block", async () => {
    const css = await Bun.file(`${SRC}/shared/tokens.css`).text();
    expect(css.match(/--added-sugar:/g)?.length).toBe(
        css.match(/--sugar:/g)?.length,
    );
});

// The redesign palette (2026-10) added these; CLAUDE.md's rule is that a colour
// is set in every theme block, so each must appear as often as --sugar does
// (four blocks: :root, the dark media query and both [data-theme] overrides).
test("every redesign token is defined in every token block", async () => {
    const css = await Bun.file(`${SRC}/shared/tokens.css`).text();
    const blocks = css.match(/--sugar:/g)?.length;
    expect(blocks).toBe(4);
    for (const token of [
        "--sodium",
        "--weight",
        "--focus",
        "--text-mute",
        "--surface-soft",
        "--surface-inset",
        "--status-over",
        "--status-over-ink",
        "--status-near",
        "--status-near-ink",
        "--status-togo",
        "--status-togo-ink",
        "--status-ok",
        "--status-ok-ink",
        "--status-nr",
        "--status-nr-ink",
        "--gauge-track",
        "--gauge-fill",
        "--gauge-ink",
        "--gauge-cap",
        "--gauge-over-track",
        "--gauge-over-fill",
        "--gauge-over-ink",
        "--pill-bg",
        "--pill-bg-hover",
    ])
        expect(css.match(new RegExp(`${token}:`, "g"))?.length, token).toBe(
            blocks,
        );
});

// The payload is millilitres because that is what a glass is logged in; a
// day's intake is read in litres.
test("water reads in litres, and an untracked day has no line at all", () => {
    expect(macrosApi.macroPanel(VALS, GOALS)).toContain(
        '2.1<span class="wsub">/2.5 L</span>',
    );
    expect(macrosApi.macroPanel({ ...VALS, water_ml: 0 }, GOALS)).not.toContain(
        "wrow",
    );
});

// ---- caffeine: milligrams, a ceiling, and no invented zero ----------------
//
// The one nutrient not measured in grams, and the one with no profile opt-in to
// hide it — so the null in the payload is the whole display gate.
const caffeineCell = (vals: Vals, goal: Vals | null) =>
    macrosApi.macroLimit(
        macroOf("caffeine_mg"),
        macrosApi.macroCtxOf(vals, goal),
    );

test("caffeine reads in whole milligrams against a ceiling", () => {
    expect(line("caffeine_mg", 320, 400)).toBe("limit 400 mg · 80 mg under");
    expect(line("caffeine_mg", 470, 400)).toBe("limit 400 mg · 70 mg over");
    // Whole milligrams even though the payload rounds to a tenth like its
    // siblings: a tenth of a milligram is below anything anyone can act on.
    expect(line("caffeine_mg", 95.4, 400)).toBe("limit 400 mg · 305 mg under");
});

// "None today" is a limit people really set, the same way it is for alcohol.
test("a caffeine limit of 0 is a real limit", () => {
    expect(line("caffeine_mg", 0, 0)).toBe("limit 0 mg · at limit");
    expect(line("caffeine_mg", 95, 0)).toBe("limit 0 mg · 95 mg over");
});

// The trap from issue #78: most meals predate the column and carry NULL, so a
// user who has never recorded caffeine must not be congratulated on being
// 400 mg under a limit they never went near.
test("caffeine never recorded renders nothing; a recorded 0 stays", () => {
    expect(caffeineCell({ caffeine_mg: null }, GOALS)).toBe("");
    expect(caffeineCell({ caffeine_mg: 0 }, GOALS)).toContain("none logged");
    expect(
        macrosApi.macroPanel({ ...VALS, caffeine_mg: null }, GOALS),
    ).not.toContain("Caffeine");
    expect(macrosApi.macroPanel(VALS, GOALS)).toContain("Caffeine");
});

test("caffeine is milligrams alone — the drink gloss is alcohol's only", () => {
    const html = caffeineCell({ caffeine_mg: 185 }, GOALS);
    // The limit underneath carries the unit; with no limit to carry it, the
    // one unit here nobody can guess goes back beside the figure.
    expect(html).toContain('<span class="mnum">185</span>');
    expect(html).toContain("limit 400 mg");
    expect(caffeineCell({ caffeine_mg: 185 }, null)).toContain(
        '185<span class="msub"> mg</span>',
    );
    expect(html).not.toContain("drinks");
    expect(
        macrosApi.macroLimit(
            macroOf("alcohol_g"),
            macrosApi.macroCtxOf({ alcohol_g: 28 }, GOALS),
        ),
    ).toContain("US drinks");
});

// Caffeine carries zero kcal, so it is a limit cell and nothing else: never a
// macro bar, never a segment of an energy split, and never evidence that a day
// was logged. Being tappable does not change that — the limits row discloses
// its meals exactly like the bars above it while staying a different kind of
// thing.
test("caffeine is a limit, not a macro", () => {
    const m = macroOf("caffeine_mg") as Macro & {
        role: string;
        parent?: string;
    };
    expect(m.role).toBe("limit");
    expect(m.parent).toBeUndefined();
    const html = macrosApi.macroPanel(VALS, GOALS, undefined, MEALS);
    // limitKeys drops the first three names, which are the macro bars — so
    // finding Caffeine here is proof it is not one of them.
    expect(limitKeys(html)).toContain("Caffeine");
    expect(macrosApi.dayHasData({ caffeine_mg: 185 })).toBe(false);
});

// ---- import widget: the alcohol opt-in ------------------------------------
//
// The map step is evaluated the way the assembler ships it: the real assembled
// widget (bridge + the transpiled csv.ts + the template) is run as one script
// with only the `initWidget({…})` bootstrap cut off, because that line is the
// one that reaches for window.parent. Everything below therefore exercises the
// same code a host runs, not a paraphrase of it.
const importWidget = await (async () => {
    const { getWidgetHtml } = await import("../../src/widgets");
    const html = await getWidgetHtml("import-meals");
    const script = html.slice(
        html.lastIndexOf("<script>") + "<script>".length,
        html.lastIndexOf("</script>"),
    );
    const boot = script.indexOf("initWidget({");
    if (boot === -1) throw new Error("import-meals bootstrap not found");
    const factory = new Function(
        `${script.slice(0, boot)}
         return {
             S,
             setDrinkUnit: (u) => { CFG = Object.assign({}, CFG, { drink_unit: u }); },
             autoMap,
             mapStep,
             buildRows,
             previewStep,
         };`,
    );
    return factory() as {
        S: Record<string, unknown> & {
            mapping: Record<string, number>;
            rows: Record<string, unknown>[];
        };
        setDrinkUnit: (u: string | null) => void;
        autoMap: () => void;
        mapStep: () => string;
        buildRows: () => void;
        previewStep: () => string;
    };
})();

// Render the map step over a one-row file. Returns its HTML.
function mapStepFor(
    headers: string[],
    row: string[],
    drinkUnit: string | null,
) {
    const w = importWidget;
    w.setDrinkUnit(drinkUnit);
    w.S.table = {
        headers,
        rows: [row],
        sourceLines: [2],
        encoding: "utf-8",
        delimiter: ",",
        decimalSeparator: ".",
        warnings: [],
        skippedTotalsRows: 0,
        skippedBlankRows: 0,
    };
    w.S.sourceApp = "";
    w.S.dateFormat = "iso";
    w.S.dateAmbiguous = false;
    w.S.energyUnit = "kcal";
    w.autoMap();
    return w.mapStep();
}

const WITH_ALCOHOL = [
    ["Date", "Food Name", "Energy (kcal)", "Alcohol (g)"],
    ["2026-07-18", "Pinot noir", "610", "17.4"],
] as const;
const NO_ALCOHOL = [
    ["Date", "Food Name", "Energy (kcal)", "Protein (g)"],
    ["2026-07-18", "Porridge", "310", "9.2"],
] as const;

// The gate is silent by design, and alcohol_g sits outside the import digest
// (CONTRACT §2) — so importing with tracking off and re-running the file after
// turning it on dedupes to a no-op that back-fills nothing. Unrecoverable and
// unannounced is the combination this notice exists to break.
test("a file with alcohol data says so when tracking is off", () => {
    const html = mapStepFor(WITH_ALCOHOL[0], WITH_ALCOHOL[1], null);
    expect(html).toContain("alcohol tracking is off");
    expect(html).toContain("will not be imported");
    // Names the column — the user's own header text — so they can tell which
    // one is meant, and names the way to keep it.
    expect(html).toContain("This file has an alcohol column (Alcohol (g))");
    expect(html).toContain("set_alcohol_tracking");
    // But never a parsed figure: suppressing those is the whole point of the
    // opt-in, and the gate must not be undone by the notice about it.
    expect(html).not.toContain("17.4");
    // Nor is the column offered for mapping while tracking is off.
    expect(html).not.toContain('data-field="alcohol_g"');
});

test("no notice when the user tracks alcohol — the column just imports", () => {
    const html = mapStepFor(WITH_ALCOHOL[0], WITH_ALCOHOL[1], "us");
    expect(html).not.toContain("alcohol tracking is off");
    expect(html).toContain('data-field="alcohol_g"');
});

test("no notice when the file has no alcohol column", () => {
    const html = mapStepFor(NO_ALCOHOL[0], NO_ALCOHOL[1], null);
    expect(html).not.toContain("alcohol tracking is off");
    expect(html).not.toContain("alcohol column");
});

// The wording is a claim about presence, so it must not fire on a header that
// merely looks alcoholic. Sugar alcohols are polyols and ABV is a percentage,
// neither of which is grams of ethanol — both are excluded from ALIASES, and
// the notice reuses that list rather than a second one that could drift.
test("the notice reuses the gate's alias list, not a looser match", () => {
    const html = mapStepFor(
        ["Date", "Food Name", "Sugar Alcohols (g)", "ABV"],
        ["2026-07-18", "Protein bar", "4.1", "0"],
        null,
    );
    expect(html).not.toContain("alcohol tracking is off");
});

// The importer parses the file in the browser, so its gate cannot be exercised
// from here; what is pinned is the part that made the leak possible, namely
// which way an absent drink_unit defaults.
test("the importer defaults to alcohol tracking OFF", async () => {
    const html = await Bun.file(`${SRC}/templates/import-meals.html`).text();
    const cfg = html.slice(html.indexOf("let CFG = {"));
    expect(cfg.slice(0, cfg.indexOf("};"))).toContain("drink_unit: null");
    // Only the two values the server's schema can emit turn it on.
    expect(html).toContain(
        'CFG.drink_unit === "us" || CFG.drink_unit === "uk"',
    );
    // Nothing leaves the browser unless it is on.
    expect(html).toContain("alcohol_g: alcoholTracked()");
});

// ---- import widget: caffeine is milligrams, and the header has to say so ---
//
// The whole naming contract exists to stop one specific import: a column headed
// "Caffeine (g)" binding to the milligram field and storing 0.18 where the
// user's own label reads 180 mg — legal, silent, and reported as a clean
// import. The guard is three parts (an ALIASES list carrying no _g spelling,
// CAFFEINE_GRAMS_RE, and the notice that explains the blank row), so all three
// are pinned here; deleting any one of them left every test passing.
const CAF_MG = [
    ["Date", "Food Name", "Energy (kcal)", "Caffeine (mg)"],
    ["2026-07-18", "Flat white", "120", "185"],
] as const;
const CAF_G = [
    ["Date", "Food Name", "Energy (kcal)", "Caffeine (g)"],
    ["2026-07-18", "Flat white", "120", "0.185"],
] as const;

test("a milligram caffeine column auto-maps, with no opt-in to satisfy", () => {
    // Both drink_unit states, because caffeine deliberately has no
    // alcohol-style gate: the alcohol opt-in must not reach it in either
    // direction.
    for (const unit of [null, "us"]) {
        const html = mapStepFor(CAF_MG[0], CAF_MG[1], unit);
        // The row is always rendered, so the selected index is what proves the
        // column bound — and the sample cell is what the user sees confirm it.
        expect(html).toContain('data-field="caffeine_mg"');
        expect(importWidget.S.mapping.caffeine_mg).toBe(3);
        expect(html).toContain(
            '<span class="ml"><span>Caffeine (mg)</span></span><span class="ms only-m">e.g. 185</span>',
        );
        expect(html).not.toContain("is in grams");
    }
});

test("a bare 'Caffeine' header maps too — the unit is only ever mg", () => {
    const html = mapStepFor(
        ["Date", "Food Name", "Energy (kcal)", "Caffeine"],
        ["2026-07-18", "Flat white", "120", "185"],
        null,
    );
    expect(html).toContain('data-field="caffeine_mg"');
    expect(importWidget.S.mapping.caffeine_mg).toBe(3);
});

test("a caffeine column headed in GRAMS is refused, and the notice says why", () => {
    const html = mapStepFor(CAF_G[0], CAF_G[1], null);
    // Never auto-mapped — this is the 1000x error the contract is about.
    expect(importWidget.S.mapping.caffeine_mg).toBe(-1);
    expect(html).toContain("is in grams");
    // Names the user's own header text, like the alcohol notice, so they can
    // tell which column is meant.
    expect(html).toContain("caffeine column (Caffeine (g))");
    // And says the loss is permanent: caffeine_mg sits outside the import
    // digest, so a re-import of the corrected file dedupes to a no-op.
    expect(html).toContain("will not fill it in");
    expect(html).toContain("before importing, not after");
});

test("caffeine reaches the row only when a column is mapped to it", () => {
    mapStepFor(CAF_MG[0], CAF_MG[1], null);
    importWidget.buildRows();
    expect(importWidget.S.rows[0]!.caffeine_mg).toBe(185);
    // And the user sees it before confirming, in milligrams. The preview
    // column is data-driven like fiber and sugar — not gated on an opt-in.
    const preview = importWidget.previewStep();
    expect(preview).toContain("Caf mg");
    expect(preview).toContain("185");

    // No caffeine column at all: the key is absent rather than a fabricated 0,
    // which is what keeps a pre-feature-shaped export out of the averages.
    mapStepFor(NO_ALCOHOL[0], NO_ALCOHOL[1], null);
    importWidget.buildRows();
    expect(importWidget.S.rows[0]!.caffeine_mg).toBeUndefined();
    expect(importWidget.previewStep()).not.toContain("Caf mg");

    // And a grams-headed column stays out of the payload entirely.
    mapStepFor(CAF_G[0], CAF_G[1], null);
    importWidget.buildRows();
    expect(importWidget.S.rows[0]!.caffeine_mg).toBeUndefined();
});

test("mealList's CAP and the extra-row cap equal MEAL_BREAKDOWN_TOP_N", async () => {
    // get_nutrition_summary keeps exactly the rows the list can show; a
    // mismatch makes the list and its "+N more" count disagree.
    const { MEAL_BREAKDOWN_TOP_N } = await import("../../src/widgets");
    const src = await Bun.file(`${SRC}/shared/macros.js`).text();
    expect(src.match(/const CAP = (\d+);/)?.[1]).toBe(
        String(MEAL_BREAKDOWN_TOP_N),
    );
    expect(src.match(/if \(rows\.length >= (\d+)\) break;/)?.[1]).toBe(
        String(MEAL_BREAKDOWN_TOP_N),
    );
});

// ---- Meal items (the "nutrition-mcp.com/meal-items" `_meta`) ----------------

type ItemRow = Record<string, unknown> & { items?: Record<string, unknown>[] };
const NUTRIENTS = [
    "calories",
    "protein_g",
    "carbs_g",
    "fat_g",
    "fiber_g",
    "sugar_g",
    "added_sugar_g",
    "alcohol_g",
    "caffeine_mg",
] as const;
function itemOf(
    name: string,
    vals: Partial<Record<(typeof NUTRIENTS)[number], number | null>>,
    amount: number | null = null,
    unit: string | null = null,
) {
    const it: Record<string, unknown> = { name, amount, unit };
    for (const k of NUTRIENTS) it[k] = vals[k] ?? null;
    return it;
}
const ITEM_MEALS = [
    {
        description: "KFC bucket",
        meal_type: "lunch",
        date: null,
        calories: 900,
        protein_g: 60,
        fat_g: 50,
        carbs_g: 40,
        fiber_g: 2.5,
    },
    {
        description: "Banana",
        meal_type: "snack",
        date: null,
        calories: 105,
        protein_g: 1.3,
        fat_g: 0.4,
        carbs_g: 27,
        fiber_g: 3.1,
    },
    {
        description: "Fusilli",
        meal_type: "dinner",
        date: null,
        calories: 500,
        protein_g: 18,
        fat_g: 12,
        carbs_g: 80,
        fiber_g: 4,
    },
];
const KFC_ITEMS = [
    itemOf(
        "Coleslaw",
        { calories: 150, protein_g: 1, fat_g: 10, carbs_g: 14, fiber_g: 2.5 },
        1,
        "cup",
    ),
    itemOf(
        "Курячі стегна",
        { calories: 600, protein_g: 55, fat_g: 38, carbs_g: 12, fiber_g: 0 },
        300,
        "g",
    ),
    itemOf(
        "Fries",
        { calories: 150, protein_g: 4, fat_g: 2, carbs_g: 14 },
        100,
        "g",
    ),
];
const FUSILLI_ITEMS = [
    itemOf(
        "Fusilli",
        { calories: 350, protein_g: 12, fat_g: 2, carbs_g: 70, fiber_g: 4 },
        100,
        "g",
    ),
    itemOf("Pesto", {
        calories: 150,
        protein_g: 6,
        fat_g: 10,
        carbs_g: 10,
        fiber_g: null,
    }),
];
const ITEMS_META = { v: 1, meals: [KFC_ITEMS, null, FUSILLI_ITEMS] };
const withItems = (raw: unknown = ITEMS_META, meals: unknown = ITEM_MEALS) =>
    macrosApi.withMealItems(
        macrosApi.mealItemsPayload(raw),
        meals,
    ) as ItemRow[];
const rowsOf = (html: string) => html.split(/<li class="md-row/).slice(1);

test("meal items join by position; rows without items stay the same object", () => {
    const rows = withItems();
    expect(rows).not.toBe(ITEM_MEALS);
    expect(rows[0]).not.toBe(ITEM_MEALS[0]);
    expect(rows[0]!.items!.map((i) => i.name)).toEqual([
        "Coleslaw",
        "Курячі стегна",
        "Fries",
    ]);
    expect(rows[1]).toBe(ITEM_MEALS[1]);
    expect(rows[2]!.items).toHaveLength(2);
    // the caller's rows are never mutated
    expect((ITEM_MEALS[0] as ItemRow).items).toBeUndefined();
});

test("a missing, malformed, future or misaligned meal-items payload returns the rows themselves", () => {
    for (const raw of [
        undefined,
        null,
        "x",
        {},
        { v: 2, meals: [KFC_ITEMS, null, FUSILLI_ITEMS] },
        { v: 1, meals: {} },
        { v: 1, meals: "nope" },
        { v: 1, meals: [KFC_ITEMS, null] }, // length mismatch
        { v: 1, meals: [KFC_ITEMS, null, FUSILLI_ITEMS, null] },
    ]) {
        expect(
            macrosApi.withMealItems(
                macrosApi.mealItemsPayload(raw),
                ITEM_MEALS,
            ),
        ).toBe(ITEM_MEALS);
    }
    expect(withItems(ITEMS_META, null)).toBeNull();
    expect(
        macrosApi.withMealItems(
            macrosApi.mealItemsPayload(ITEMS_META),
            undefined,
        ),
    ).toBeUndefined();
    // Slots that validate to nothing leave every row as it was.
    const nothing = withItems({ v: 1, meals: [[], "x", [{ name: "" }]] });
    nothing.forEach((r, i) => expect(r).toBe(ITEM_MEALS[i]!));
});

test("meal items are rebuilt from whitelisted fields only, and capped at 30", () => {
    const rows = withItems({
        v: 1,
        meals: [
            [
                null,
                "Coleslaw",
                { name: 42 },
                { name: "" },
                {
                    name: "Fries",
                    amount: "100",
                    unit: 5,
                    calories: "150",
                    protein_g: NaN,
                    fat_g: Infinity,
                    carbs_g: 14,
                    evil: "<script>",
                    position: 3,
                },
            ],
            null,
            Array.from({ length: 40 }, (_, i) =>
                itemOf(`item ${i}`, { calories: i }),
            ),
        ],
    });
    expect(rows[0]!.items).toEqual([
        {
            name: "Fries",
            amount: null,
            unit: null,
            calories: null,
            protein_g: null,
            carbs_g: 14,
            fat_g: null,
            saturated_fat_g: null,
            trans_fat_g: null,
            fiber_g: null,
            sugar_g: null,
            added_sugar_g: null,
            alcohol_g: null,
            caffeine_mg: null,
        },
    ]);
    expect(rows[2]!.items).toHaveLength(30);
    expect(rows[2]!.items![29]!.name).toBe("item 29");
});

test("only rows whose meal has items get an expander, and the plain rows keep today's markup", () => {
    const fat = macroOf("fat_g");
    const plain = macrosApi.mealList(fat, ITEM_MEALS);
    const html = macrosApi.mealList(fat, withItems());
    // Sorted by fat: KFC 50, Fusilli 12, Banana 0.4.
    const rows = rowsOf(html);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toStartWith(' has-items">');
    expect(rows[0]).toContain(
        '<button type="button" class="md-open" data-meal-open aria-expanded="false" aria-controls="md-items-fat_g-0">',
    );
    expect(rows[0]).toContain(
        '<ul class="md-items" id="md-items-fat_g-0" aria-live="off" hidden>',
    );
    expect(rows[0]).toContain(
        '<span class="md-count" aria-hidden="true">3</span>',
    );
    expect(rows[0]).toContain('<span class="sr-only">3 ingredients</span>');
    // the same value markup a plain row carries (fmt here drops a trailing .0)
    expect(rows[0]).toContain('50<span class="md-unit">g</span></span>');
    expect(rows[1]).toContain('aria-controls="md-items-fat_g-1"');
    expect(rows[1]).toContain('<span class="sr-only">2 ingredients</span>');
    // The banana has no items: byte for byte the row it was without the payload.
    expect(rows[2]).toBe(rowsOf(plain)[2]!);
    expect(rows[2]).not.toContain("data-meal-open");
    // and without the payload no row has one
    expect(plain).not.toContain("data-meal-open");
    expect(plain).not.toContain("md-items");
});

test("one ingredient reads in the singular", () => {
    const rows = withItems({
        v: 1,
        meals: [[KFC_ITEMS[0]], null, null],
    });
    const html = macrosApi.mealList(macroOf("calories"), rows);
    expect(html).toContain('<span class="sr-only">1 ingredient</span>');
});

test("items sort by the selected metric, biggest first, ties in logged order, missing last", () => {
    const names = (key: string) => {
        const html = macrosApi.mealList(macroOf(key), withItems());
        const kfc = rowsOf(html).find((r) => r.includes("KFC bucket"))!;
        return [...kfc.matchAll(/<span class="md-iname">([^<]*)<\/span>/g)].map(
            (m) => m[1],
        );
    };
    // calories 150 / 600 / 150: the tie keeps Coleslaw ahead of Fries.
    expect(names("calories")).toEqual(["Курячі стегна", "Coleslaw", "Fries"]);
    // carbs 14 / 12 / 14
    expect(names("carbs_g")).toEqual(["Coleslaw", "Fries", "Курячі стегна"]);
    // fiber 2.5 / 0 / missing: the recorded 0 ranks above the missing one.
    expect(names("fiber_g")).toEqual(["Coleslaw", "Курячі стегна", "Fries"]);
});

test("an item without the metric reads –; a recorded 0 reads 0; amounts show with their unit", () => {
    const html = macrosApi.mealList(macroOf("fiber_g"), withItems());
    const kfc = rowsOf(html).find((r) => r.includes("KFC bucket"))!;
    const items = kfc.split('<li class="md-item">').slice(1);
    expect(items[0]).toContain(
        '<span class="md-ival">2.5<span class="md-unit">g</span></span><span class="md-iname">Coleslaw</span><span class="md-iamt">1 cup</span>',
    );
    expect(items[1]).toContain(
        '<span class="md-ival">0<span class="md-unit">g</span></span><span class="md-iname">Курячі стегна</span><span class="md-iamt">300 g</span>',
    );
    expect(items[2]).toContain(
        '<span class="md-ival"><span class="md-none" role="img" aria-label="not recorded">–</span></span><span class="md-iname">Fries</span>',
    );
    // Pesto has neither amount nor unit, so no amount span at all.
    const fus = rowsOf(html).find((r) => r.includes("Fusilli"))!;
    const pesto = fus
        .split('<li class="md-item">')
        .find((r) => r.includes("Pesto"))!;
    expect(pesto).not.toContain("md-iamt");
    expect(pesto).toContain('aria-label="not recorded">–');
    // Item values share the meal row's precision: calories stay whole.
    const cal = macrosApi.mealList(macroOf("calories"), withItems());
    expect(cal).toContain(
        '<span class="md-ival">600<span class="md-unit">kcal</span></span>',
    );
});

test("added-sugar extra rows never get an expander", () => {
    // The extras are rebuilt from four fields (addedSugarExtraRows), so an
    // `items` sent on one is dropped, and the meal-items join is over the
    // kept rows only.
    const as = macrosApi.addedSugarPayload({
        v: 1,
        goal: 25,
        meals: { a: 1, b: 2, c: 3 },
        extra: [
            {
                description: "Sweet tea",
                meal_type: "snack",
                date: null,
                added_sugar_g: 30,
                items: [itemOf("Sugar", { added_sugar_g: 30 })],
            },
        ],
    });
    const merged = macrosApi.withAddedSugar(
        as,
        40,
        { added_sugar_g: 40 },
        null,
        ITEM_MEALS,
    );
    const meals = withItems(ITEMS_META, merged.meals);
    const ctx = macrosApi.macroCtxOf(
        merged.vals,
        merged.goal,
        undefined,
        meals,
        { extraRows: merged.extraRows },
    );
    const html = macrosApi.mealList(macroOf("added_sugar_g"), meals, ctx);
    const rows = rowsOf(html);
    expect(rows[0]).toContain("Sweet tea");
    expect(rows[0]).not.toContain("data-meal-open");
    expect(html.match(/data-meal-open/g)).toHaveLength(2);
});

test("meal items never touch the strip itself", () => {
    expect(
        macrosApi.macroPanel(
            VALS,
            GOALS,
            undefined,
            withItems(ITEMS_META, MEALS) as unknown[],
        ),
    ).toBe(macrosApi.macroPanel(VALS, GOALS, undefined, MEALS));
});

test("every template with a breakdown reads the meal-items `_meta` key", async () => {
    const { MEAL_ITEMS_META_KEY } = await import("../../src/widgets");
    expect(MEAL_ITEMS_META_KEY).toBe("nutrition-mcp.com/meal-items");
    for (const t of [
        "nutrition-summary",
        "goal-progress",
        "meal-logged",
        "component-gallery",
    ]) {
        const html = await Bun.file(`${SRC}/templates/${t}.html`).text();
        expect(html, t).toContain(JSON.stringify(MEAL_ITEMS_META_KEY));
        expect(html, t).toContain("withMealItems(");
        // after added sugar, on its merged rows
        expect(html.indexOf("withMealItems("), t).toBeGreaterThan(
            html.indexOf("withAddedSugar("),
        );
    }
});

test("the widget's meal-items cap equals MAX_ITEMS_PER_MEAL", async () => {
    const { MAX_ITEMS_PER_MEAL } = await import("../../src/meal-items");
    const src = await Bun.file(`${SRC}/shared/macros.js`).text();
    expect(src.match(/const MEAL_ITEMS_CAP = (\d+);/)?.[1]).toBe(
        String(MAX_ITEMS_PER_MEAL),
    );
});

test("the meal-items expander uses a visually-hidden utility that exists", async () => {
    const css = await Bun.file(`${SRC}/shared/base.css`).text();
    expect(css).toContain(".sr-only {");
});

// The breakdown region is aria-live, so a list made visible inside it would be
// read out item by item; each item list opts out, and the region itself stays
// live for the breakdown swap.
test("an opened item list is not announced by the breakdown's live region", () => {
    const html = macrosApi.mealList(macroOf("fat_g"), withItems());
    const lists = html.match(/<ul class="md-items"[^>]*>/g) ?? [];
    expect(lists.length).toBeGreaterThan(0);
    for (const l of lists) expect(l).toContain('aria-live="off"');
    expect(
        macrosApi.macroPanel(VALS, GOALS, undefined, withItems() as unknown[]),
    ).toContain('<div class="macro-detail psec" hidden aria-live="polite">');
});

test("a second breakdown on one page can take its own id namespace", () => {
    const fat = macroOf("fat_g");
    const meals = withItems() as unknown[];
    const ctx = { ...macrosApi.macroCtxOf(VALS, GOALS, undefined, meals) };
    const live = macrosApi.mealList(fat, meals, ctx);
    const pinned = macrosApi.mealList(fat, meals, {
        ...ctx,
        idPrefix: "md-items-pinned",
    });
    const ids = (h: string) =>
        [...h.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]!);
    const controls = (h: string) =>
        [...h.matchAll(/aria-controls="([^"]+)"/g)].map((m) => m[1]!);
    expect(ids(live)).toEqual(["md-items-fat_g-0", "md-items-fat_g-1"]);
    expect(ids(pinned)).toEqual([
        "md-items-pinned-fat_g-0",
        "md-items-pinned-fat_g-1",
    ]);
    expect(controls(pinned)).toEqual(ids(pinned));
    expect(ids(live).filter((id) => ids(pinned).includes(id))).toEqual([]);
});

test("the component gallery's pinned breakdown does not reuse the live strip's ids", async () => {
    const html = await Bun.file(
        `${SRC}/templates/component-gallery.html`,
    ).text();
    expect(html).toMatch(
        /macroDetailBody\(CARBS, \{\s*\.\.\.macroCtxOf\(TOTALS, GOALS, undefined, ITEM_MEALS\),[^}]*idPrefix: "md-items-pinned",/,
    );
});

test("the meal-row expander's focus ring and item layout rules in macros.css", async () => {
    const css = await Bun.file(`${SRC}/shared/macros.css`).text();
    // The focus ring must outrank the open row's outline, after it in source
    // order and at least as specific (0,3,1 vs 0,3,0).
    const open = css.indexOf(".md-row.open .md-open {");
    const focus = css.indexOf(".md-row.open .md-open:focus-visible {");
    expect(open).toBeGreaterThan(-1);
    expect(focus).toBeGreaterThan(open);
    expect(css).toMatch(
        /\.md-row\.open \.md-open:focus-visible \{\s*outline: 2px solid var\(--accent\);\s*outline-offset: -2px;/,
    );
    // A long amount/unit shrinks and wraps instead of squeezing the name.
    const amt = css.match(/\.md-iamt \{([^}]*)\}/)?.[1] ?? "";
    expect(amt).not.toMatch(/flex: none/);
    expect(amt).toContain("flex: 0 1 auto;");
    expect(amt).toContain("min-width: 0;");
    expect(amt).toContain("max-width: 32%;");
    expect(amt).toContain("overflow-wrap: anywhere;");
});

// ---- Saturated and trans fat, from the result's `_meta` --------------------
// The payload is SaturatedFatMeta (src/saturated-fat.ts): saturated fat's
// ceiling and per-day figures, with per-meal values joined by position. Trans
// fat has no ceiling and no goal, whatever its payload says.
const SAT_DAY = {
    v: 1,
    goal: 20,
    days: { "2026-10-04": 24.5 },
    meals: { "meal-a": 14.2, "meal-b": 10.3 },
};
const SAT_ROWS = [
    { description: "Cheese toastie", calories: 480 },
    { description: "Cola", calories: 140 },
];

test("without saturated-fat `_meta` the strip is unchanged", () => {
    const out = macrosApi.withSaturatedFat(
        undefined,
        ["2026-10-04"],
        VALS,
        GOALS,
        SAT_ROWS,
    );
    expect(out.vals).toBe(VALS);
    expect(out.goal).toBe(GOALS);
    expect(out.meals).toBe(SAT_ROWS);
    expect(macrosApi.macroPanel(out.vals, out.goal, undefined, out.meals)).toBe(
        macrosApi.macroPanel(VALS, GOALS, undefined, SAT_ROWS),
    );
});

test("saturated fat alone opens the fats row at full width, with its ceiling", () => {
    const out = macrosApi.withSaturatedFat(
        SAT_DAY,
        ["2026-10-04"],
        VALS,
        GOALS,
        null,
    );
    expect(out.vals.saturated_fat_g).toBe(24.5);
    expect(out.goal!.saturated_fat_g).toBe(20);
    const html = macrosApi.macroPanel(out.vals, out.goal, undefined, null);
    expect(limitRows(html)[0]).toEqual({
        cls: "mgrid lim pair psec",
        style: "--lc:1;--lcw:1",
        keys: ["Saturated fat"],
    });
    expect(limitKeys(html)).toEqual([
        "Saturated fat",
        "Sugar",
        "Alcohol",
        "Caffeine",
        "Fiber",
    ]);
    expect(html).toContain("limit 20 g · 4.5 g over");
});

test("a limit with no recorded saturated fat that day says not recorded", () => {
    const out = macrosApi.withSaturatedFat(
        { v: 1, goal: 20, days: { "2026-10-04": null } },
        ["2026-10-04"],
        VALS,
        GOALS,
        null,
    );
    expect(out.vals.saturated_fat_g).toBeUndefined();
    const html = macrosApi.macroPanel(out.vals, out.goal, undefined, null);
    expect(html).toContain("not recorded");
    expect(limitKeys(html)[0]).toBe("Saturated fat");
});

test("with no saturated-fat limit and no figure the cell stays hidden", () => {
    const out = macrosApi.withSaturatedFat(
        { v: 1, goal: null, days: { "2026-10-04": null } },
        ["2026-10-04"],
        VALS,
        GOALS,
        null,
    );
    const html = macrosApi.macroPanel(out.vals, out.goal, undefined, null);
    expect(html).not.toContain("Saturated fat");
    expect(html).not.toContain("lim pair");
});

test("trans fat shows its figure with no limit, beside saturated fat", () => {
    const out = macrosApi.withSaturatedFat(
        {
            v: 1,
            goal: 20,
            days: { "2026-10-04": 24.5 },
            trans: { days: { "2026-10-04": 0.4 }, goal: 2 },
        },
        ["2026-10-04"],
        VALS,
        GOALS,
        null,
    );
    expect(out.vals.trans_fat_g).toBe(0.4);
    // A trans goal in the payload is ignored: trans fat has no ceiling.
    expect(out.goal!.trans_fat_g).toBeUndefined();
    const html = macrosApi.macroPanel(out.vals, out.goal, undefined, null);
    expect(limitRows(html)[0]).toEqual({
        cls: "mgrid lim pair psec",
        style: "--lc:2;--lcw:2",
        keys: ["Saturated fat", "Trans fat"],
    });
    expect(html).toContain(
        '<span class="mnum">0.4<span class="msub"> g</span></span>',
    );
    expect(html).toContain("no goal set");
});

test("a lone trans fat cell takes its own full-width row, leaving four limits", () => {
    const out = macrosApi.withSaturatedFat(
        { v: 1, goal: null, trans: { days: { "2026-10-04": 0.4 } } },
        ["2026-10-04"],
        VALS,
        GOALS,
        null,
    );
    const html = macrosApi.macroPanel(out.vals, out.goal, undefined, null);
    expect(limitRows(html)).toEqual([
        {
            cls: "mgrid lim pair psec",
            style: "--lc:1;--lcw:1",
            keys: ["Trans fat"],
        },
        {
            cls: "mgrid lim n4 psec",
            style: "--lc:2;--lcw:4",
            keys: ["Sugar", "Alcohol", "Caffeine", "Fiber"],
        },
    ]);
});

test("malformed or future saturated-fat `_meta` merges nothing", () => {
    expect(macrosApi.saturatedFatPayload({ v: 2, goal: 20 })).toBeNull();
    expect(macrosApi.saturatedFatPayload("nope")).toBeNull();
    const out = macrosApi.withSaturatedFat(
        { v: 2, goal: 20, days: { "2026-10-04": 24.5 } },
        ["2026-10-04"],
        VALS,
        GOALS,
        SAT_ROWS,
    );
    expect(out.vals).toBe(VALS);
    expect(out.goal).toBe(GOALS);
    expect(out.meals).toBe(SAT_ROWS);
});

test("non-finite day figures are not recorded, never zero", () => {
    const out = macrosApi.withSaturatedFat(
        {
            v: 1,
            goal: null,
            days: {
                "2026-10-04": "24" as unknown as number,
                "2026-10-05": NaN,
            },
        },
        ["2026-10-04", "2026-10-05"],
        VALS,
        GOALS,
        null,
    );
    expect(out.vals.saturated_fat_g).toBeUndefined();
});

test("per-meal values join by position, and only when the counts agree", () => {
    const joined = macrosApi.withSaturatedFat(
        SAT_DAY,
        ["2026-10-04"],
        VALS,
        GOALS,
        SAT_ROWS,
    ).meals as Array<Record<string, unknown>>;
    expect(joined[0]!.saturated_fat_g).toBe(14.2);
    expect(joined[1]!.saturated_fat_g).toBe(10.3);
    // A row the payload does not have a figure for gets null, not 0.
    const partial = macrosApi.withSaturatedFat(
        { v: 1, goal: null, meals: { "meal-a": null, "meal-b": 3 } },
        [],
        VALS,
        GOALS,
        SAT_ROWS,
    ).meals as Array<Record<string, unknown>>;
    expect(partial[0]!.saturated_fat_g).toBeNull();
    // A count mismatch leaves the rows as they were.
    const mismatch = macrosApi.withSaturatedFat(SAT_DAY, [], VALS, GOALS, [
        SAT_ROWS[0],
    ]).meals as Array<Record<string, unknown>>;
    expect(mismatch[0]).toBe(SAT_ROWS[0]);
});

test("ingredient rows show each item's saturated fat, biggest first", () => {
    const meals = macrosApi.withMealItems(
        macrosApi.mealItemsPayload({
            v: 1,
            meals: [
                [
                    {
                        name: "Cheese",
                        amount: 30,
                        unit: "g",
                        saturated_fat_g: 6.1,
                    },
                    {
                        name: "Bread",
                        amount: 60,
                        unit: "g",
                        saturated_fat_g: 0.2,
                    },
                ],
                null,
            ],
        }),
        [
            { description: "Toastie", saturated_fat_g: 6.3 },
            { description: "Cola", saturated_fat_g: 0 },
        ],
    );
    const html = macrosApi.mealList(
        macroOf("saturated_fat_g"),
        meals as unknown[],
    );
    expect(html.indexOf("Cheese")).toBeLessThan(html.indexOf("Bread"));
    expect(html).toContain("6.1");
    expect(html).toContain("Toastie");
});

// ---- Nutrient sources (USDA / OFF / yours / est. tags) --------------------
// Built the way the server builds `_meta["nutrition-mcp.com/nutrient-sources"]`
// (src/provenance.ts metaFor): per row, per nutrient, one tag.
const sourcesApi = macrosApi as unknown as {
    nutrientSourcesPayload: (raw: unknown) => unknown;
    withNutrientSources: (
        payload: unknown,
        meals: unknown[],
        items: MealItemsPayload | null,
    ) => unknown[];
};
type El = {
    tag: string;
    attrs: Record<string, string>;
    ancestors: El[];
};
const VOID_TAGS = new Set(["br", "img", "input", "hr", "meta", "link"]);
// Every element in a fragment, with its ancestors: the nesting the browser
// would build, read through Bun's HTMLRewriter (no DOM library is installed).
async function elementsOf(html: string): Promise<El[]> {
    const all: El[] = [];
    const stack: El[] = [];
    await new HTMLRewriter()
        .on("*", {
            element(el) {
                const node: El = {
                    tag: el.tagName,
                    attrs: Object.fromEntries(el.attributes),
                    ancestors: [...stack],
                };
                all.push(node);
                if (!el.selfClosing && !VOID_TAGS.has(el.tagName)) {
                    stack.push(node);
                    el.onEndTag(() => {
                        stack.pop();
                    });
                }
            },
        })
        .transform(new Response(html))
        .text();
    return all;
}
const classOf = (e: El) => (e.attrs.class ?? "").split(/\s+/);
const srcTags = (els: El[]) =>
    els.filter((e) => classOf(e).includes("src-tag"));

const SOURCE_KFC = {
    calories: {
        s: "usda",
        ref: "171477",
        name: "Chicken, fried, KFC",
        data_type: "Survey (FNDDS)",
    },
    protein_g: { s: "estimate" },
    fat_g: {
        s: "mixed",
        parts: [
            { s: "usda", share: 67 },
            { s: "estimate", share: 33 },
        ],
    },
    carbs_g: { s: "user" },
    fiber_g: { s: "openfoodfacts", ref: "5449000000996", name: "Cola" },
};
const SOURCE_KFC_ITEMS = [
    {
        calories: { s: "usda", ref: "170000", name: "Coleslaw" },
        carbs_g: { s: "estimate" },
    },
    null,
    { fat_g: { s: "user" } },
];
const SOURCE_FUSILLI_ITEMS = [
    {
        calories: { s: "usda", ref: "169723", name: "Pasta, dry" },
        fiber_g: { s: "usda", ref: "169723" },
    },
    // Pesto has no fiber figure, so its tag is never shown.
    { fiber_g: { s: "estimate" } },
];
const SOURCES = {
    v: 1,
    meals: [
        { meal: SOURCE_KFC, items: SOURCE_KFC_ITEMS },
        null,
        { meal: { calories: { s: "user" } }, items: SOURCE_FUSILLI_ITEMS },
    ],
};
const itemsPayload = () => macrosApi.mealItemsPayload(ITEMS_META);
const rowsWithSources = (payload: unknown = SOURCES) =>
    sourcesApi.withNutrientSources(
        sourcesApi.nutrientSourcesPayload(payload),
        withItems(),
        itemsPayload(),
    ) as ItemRow[];

test("rows without sources are byte-identical to today's", () => {
    const fat = macroOf("fat_g");
    const plain = macrosApi.mealList(fat, withItems());
    const nulls = sourcesApi.withNutrientSources(
        sourcesApi.nutrientSourcesPayload({
            v: 1,
            meals: [
                { meal: null, items: null },
                null,
                { meal: null, items: null },
            ],
        }),
        withItems(),
        itemsPayload(),
    );
    expect(macrosApi.mealList(fat, nulls)).toBe(plain);
    expect(plain).not.toContain("src-");
    expect(plain).not.toContain("has-src");
});

test("a tag is shown only where the row has a value", async () => {
    // Fibre: the KFC meal's own tag, and Fusilli's item whose fibre is 4 g.
    // Pesto's fibre is null, so its estimate tag is not shown.
    const html = macrosApi.mealList(macroOf("fiber_g"), rowsWithSources());
    const els = await elementsOf(html);
    expect(srcTags(els)).toHaveLength(2);
    const pestoItem = html
        .split(/<li class="md-item/)
        .map((chunk) => chunk.split("</li>")[0]!)
        .find((chunk) => chunk.includes("Pesto"));
    expect(pestoItem).toBeDefined();
    expect(pestoItem!).not.toContain("src-tag");
    // A null value on an item that has no tag at all is a plain "–" row.
    expect(html).toContain('role="img" aria-label="not recorded">–</span>');
});

test("a meal row and its ingredient rows carry tags, each with a reveal", async () => {
    const html = macrosApi.mealList(macroOf("calories"), rowsWithSources());
    const els = await elementsOf(html);
    const buttons = els.filter((e) => "data-src-open" in e.attrs);
    expect(buttons.length).toBeGreaterThanOrEqual(3);
    // Each reveal is a hidden div, named by its button's aria-controls.
    for (const b of buttons) {
        expect(b.tag).toBe("button");
        expect(b.attrs.type).toBe("button");
        expect(b.attrs["aria-expanded"]).toBe("false");
        const reveal = els.find((e) => e.attrs.id === b.attrs["aria-controls"]);
        expect(reveal).toBeDefined();
        expect(classOf(reveal!)).toContain("src-detail");
        expect(reveal!.attrs.hidden).toBeDefined();
    }
    // The meal's tag is a sibling of the row's own button, never inside it.
    const mealTag = buttons.find((b) =>
        (b.attrs.class ?? "").includes("src-usda"),
    );
    expect(mealTag).toBeDefined();
    expect(mealTag!.ancestors.some((a) => classOf(a).includes("md-open"))).toBe(
        false,
    );
    // Ingredient tags sit inside the open list, never a button in a button.
    const itemTag = buttons.find(
        (b) =>
            (b.attrs.class ?? "").includes("src-usda") &&
            b.ancestors.some((a) => classOf(a).includes("md-items")),
    );
    expect(itemTag).toBeDefined();
    expect(
        buttons.every((b) => !b.ancestors.some((a) => a.tag === "button")),
    ).toBe(true);
    expect(html).toContain(
        '<button type="button" class="src-tag src-usda" data-src-open aria-expanded="false" aria-controls="md-items-src-calories-0" aria-label="Source: USDA, Show source details">USDA</button>',
    );
    expect(html).toContain(
        '<div class="src-detail" id="md-items-src-calories-0" hidden aria-live="off">Chicken, fried, KFC · FoodData Central 171477 · data type: Survey (FNDDS)</div>',
    );
    // A row that gained a tag is marked for the flex layout, and only that row.
    expect(html).toContain('<li class="md-row has-items has-src">');
});

test("a mixed tag reveals its parts with whole-percent shares", () => {
    const html = macrosApi.mealList(macroOf("fat_g"), rowsWithSources());
    expect(html).toContain(
        '<button type="button" class="src-tag src-mixed" data-src-open',
    );
    expect(html).toContain("USDA 67% · est. 33%</div>");
});

test("a static tag is a labelled span, not a button", async () => {
    const html = macrosApi.mealList(macroOf("protein_g"), rowsWithSources());
    const els = await elementsOf(html);
    const estimate = srcTags(els).find((e) =>
        classOf(e).includes("src-estimate"),
    );
    expect(estimate).toBeDefined();
    expect(estimate!.tag).toBe("span");
    expect(estimate!.attrs.role).toBe("img");
    expect(estimate!.attrs["aria-label"]).toBe("Source: est.");
    expect("data-src-open" in estimate!.attrs).toBe(false);
});

test("the alcohol row takes its tag like any other", () => {
    const meals = [{ description: "Pint", meal_type: "dinner", alcohol_g: 17 }];
    const rows = sourcesApi.withNutrientSources(
        sourcesApi.nutrientSourcesPayload({
            v: 1,
            meals: [
                {
                    meal: {
                        alcohol_g: {
                            s: "usda",
                            ref: "174848",
                            name: "Beer, regular",
                        },
                    },
                    items: null,
                },
            ],
        }),
        meals,
        null,
    );
    const html = macrosApi.mealList(macroOf("alcohol_g"), rows);
    expect(html).toContain('class="src-tag src-usda"');
    expect(html).toContain("Beer, regular · FoodData Central 174848");
});

test("names, ids and kinds are escaped or refused, never rendered raw", () => {
    const hostile = sourcesApi.withNutrientSources(
        sourcesApi.nutrientSourcesPayload({
            v: 1,
            meals: [
                {
                    meal: {
                        calories: {
                            s: "openfoodfacts",
                            ref: "5449000000996",
                            name: '<img src=x onerror="alert(1)">Cola',
                        },
                    },
                    items: null,
                },
            ],
        }),
        [{ description: "Cola", calories: 140 }],
        null,
    );
    const html = macrosApi.mealList(macroOf("calories"), hostile);
    expect(html).not.toContain("<img");
    expect(html).toContain(
        "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;Cola",
    );
});

test("a name longer than 60 characters is cut to the server's own cap", () => {
    const long = "x".repeat(200);
    const rows = sourcesApi.withNutrientSources(
        sourcesApi.nutrientSourcesPayload({
            v: 1,
            meals: [
                {
                    meal: { calories: { s: "usda", ref: "1", name: long } },
                    items: null,
                },
            ],
        }),
        [{ description: "Cola", calories: 140 }],
        null,
    );
    const html = macrosApi.mealList(macroOf("calories"), rows);
    expect(html).toContain("x".repeat(60) + " · FoodData Central 1</div>");
    expect(html).not.toContain("x".repeat(61));
});

test("untrusted sources are refused, and only the bad tag is lost", () => {
    const meals = [{ description: "Cola", calories: 140, protein_g: 0 }];
    const row = (tag: unknown) =>
        sourcesApi.withNutrientSources(
            sourcesApi.nutrientSourcesPayload({
                v: 1,
                meals: [{ meal: { calories: tag }, items: null }],
            }),
            meals,
            null,
        );
    const tagged = (tag: unknown) =>
        macrosApi.mealList(macroOf("calories"), row(tag));
    // an unknown kind
    expect(tagged({ s: "bogus" })).not.toContain("src-tag");
    // a ref that is not digits
    expect(tagged({ s: "usda", ref: "17<7" })).not.toContain("src-tag");
    // a ref on a kind that names no record
    expect(tagged({ s: "user", ref: "171477" })).not.toContain("src-tag");
    // a non-finite or out-of-range share
    expect(
        tagged({
            s: "mixed",
            parts: [{ s: "usda", share: Number.POSITIVE_INFINITY }],
        }),
    ).not.toContain("src-tag");
    expect(
        tagged({ s: "mixed", parts: [{ s: "usda", share: 101 }] }),
    ).not.toContain("src-tag");
    // a mixed tag whose part names a kind it does not know
    expect(
        tagged({ s: "mixed", parts: [{ s: "mixed", share: 50 }] }),
    ).not.toContain("src-tag");
    // a mixed tag that names one kind twice
    expect(
        tagged({
            s: "mixed",
            parts: [
                { s: "usda", share: 50 },
                { s: "usda", share: 50 },
            ],
        }),
    ).not.toContain("src-tag");
    // a mixed tag whose shares do not sum to 100
    expect(
        tagged({
            s: "mixed",
            parts: [
                { s: "usda", share: 60 },
                { s: "estimate", share: 30 },
            ],
        }),
    ).not.toContain("src-tag");
    // a valid tag still renders
    expect(tagged({ s: "user" })).toContain('class="src-tag src-user"');
    // a payload that is not an object, has no meals array, or is another version
    expect(sourcesApi.nutrientSourcesPayload(null)).toBeNull();
    expect(sourcesApi.nutrientSourcesPayload([])).toBeNull();
    expect(sourcesApi.nutrientSourcesPayload({ v: 2, meals: [] })).toBeNull();
    expect(sourcesApi.nutrientSourcesPayload({ v: 1, meals: "x" })).toBeNull();
    // a length mismatch joins nothing: the rows are the same object
    const same = sourcesApi.withNutrientSources(
        sourcesApi.nutrientSourcesPayload({ v: 1, meals: [] }),
        meals,
        null,
    );
    expect(same).toBe(meals);
});

test("a slot whose item count disagrees drops its item tags, and keeps the meal's", () => {
    const short = {
        v: 1,
        meals: [
            { meal: SOURCE_KFC, items: [SOURCE_KFC_ITEMS[0]] },
            null,
            {
                meal: null,
                items: [...SOURCE_FUSILLI_ITEMS, SOURCE_FUSILLI_ITEMS[0]],
            },
        ],
    };
    const rows = rowsWithSources(short);
    const kfc = rows[0]! as Record<string, unknown> & {
        items: Record<string, unknown>[];
    };
    expect(kfc.sourceTags).toBeDefined();
    expect(kfc.items.every((it) => it.sourceTags === undefined)).toBe(true);
    // one item too many for its raw slot: that slot drops its tags too
    const fusilli = rows[2]! as Record<string, unknown> & {
        items: Record<string, unknown>[];
    };
    expect(fusilli.items.every((it) => it.sourceTags === undefined)).toBe(true);
});

test("the sources payload is aligned by position, not by description", () => {
    const meals = [{ description: "Only meal", calories: 500 }];
    const rows = sourcesApi.withNutrientSources(
        sourcesApi.nutrientSourcesPayload({
            v: 1,
            meals: [{ meal: { calories: { s: "user" } }, items: null }],
        }),
        meals,
        null,
    ) as Record<string, unknown>[];
    expect(rows[0]!.sourceTags).toEqual({ calories: { s: "user" } });
    // the rows the caller passed are not changed
    expect(meals[0]).not.toHaveProperty("sourceTags");
});

// A minimal element tree for driving sourceToggle / mealRowToggle. No DOM
// library is installed, and these functions only need closest, contains,
// querySelector(All) over a few selectors, classList, hidden and attributes.
class FakeNode {
    tag: string;
    attrs = new Map<string, string>();
    classes = new Set<string>();
    hidden = false;
    parentElement: FakeNode | null = null;
    children: FakeNode[] = [];
    classList = {
        toggle: (c: string, on?: boolean) => {
            const want = on ?? !this.classes.has(c);
            if (want) this.classes.add(c);
            else this.classes.delete(c);
            return want;
        },
        contains: (c: string) => this.classes.has(c),
    };
    constructor(tag: string, attrs: Record<string, string> = {}) {
        this.tag = tag;
        for (const [k, v] of Object.entries(attrs)) {
            if (k === "class")
                v.split(/\s+/).forEach((c) => this.classes.add(c));
            else this.attrs.set(k, v);
        }
    }
    add(...kids: FakeNode[]) {
        for (const k of kids) {
            k.parentElement = this;
            this.children.push(k);
        }
        return this;
    }
    getAttribute(n: string) {
        return this.attrs.has(n) ? this.attrs.get(n)! : null;
    }
    setAttribute(n: string, v: string) {
        this.attrs.set(n, v);
    }
    matches(compound: string) {
        const re = /\.([\w-]+)|\[([\w-]+)(?:='([^']*)')?\]/g;
        let m: RegExpExecArray | null;
        let any = false;
        while ((m = re.exec(compound))) {
            any = true;
            if (m[1]) {
                if (!this.classes.has(m[1])) return false;
            } else if (m[2]) {
                if (!this.attrs.has(m[2])) return false;
                if (m[3] !== undefined && this.attrs.get(m[2]) !== m[3])
                    return false;
            }
        }
        return any;
    }
    closest(sel: string): FakeNode | null {
        for (let e: FakeNode | null = this; e; e = e.parentElement) {
            if (e.matches(sel)) return e;
        }
        return null;
    }
    contains(n: FakeNode | null): boolean {
        for (let e = n; e; e = e.parentElement) if (e === this) return true;
        return false;
    }
    descendants(): FakeNode[] {
        const out: FakeNode[] = [];
        const walk = (n: FakeNode) =>
            n.children.forEach((c) => {
                out.push(c);
                walk(c);
            });
        walk(this);
        return out;
    }
    querySelectorAll(sel: string): FakeNode[] {
        if (sel.startsWith(":scope > ")) {
            const compound = sel.slice(":scope > ".length);
            return this.children.filter((c) => c.matches(compound));
        }
        return this.descendants().filter((c) => c.matches(sel));
    }
    querySelector(sel: string): FakeNode | null {
        return this.querySelectorAll(sel)[0] ?? null;
    }
}
const fakeReveal = () => {
    const d = new FakeNode("div", { class: "src-detail" });
    d.hidden = true;
    return d;
};
const fakeTag = () =>
    new FakeNode("button", {
        class: "src-tag src-usda",
        "data-src-open": "",
        "aria-expanded": "false",
    });
// Row A: a meal-level tag and an ingredient with its own tag. Row B: the same
// shape with one ingredient. Built the way mealRowWithItems / sourceTagHtml
// lay them out, so each reveal is a sibling of its own tag.
function disclosureFixture() {
    const root = new FakeNode("div", { class: "macro-detail" });
    const list = new FakeNode("ul", { class: "md-list" });
    root.add(list);
    const row = (name: string) => {
        const btn = new FakeNode("button", {
            "data-meal-open": "",
            "aria-expanded": "false",
        });
        const tag = fakeTag();
        const reveal = fakeReveal();
        const ingTag = fakeTag();
        const ingReveal = fakeReveal();
        const items = new FakeNode("ul", {
            class: "md-items",
            "aria-live": "off",
        });
        items.hidden = true;
        items.add(new FakeNode("li").add(ingTag, ingReveal));
        const li = new FakeNode("li", { class: `md-row has-items ${name}` });
        li.add(btn, tag, reveal, items);
        list.add(li);
        return { btn, tag, reveal, ingTag, ingReveal, items, li };
    };
    return { root, a: row("a"), b: row("b") };
}
const expandedDisclosures = (root: FakeNode) => ({
    rows: root
        .querySelectorAll("[data-meal-open]")
        .filter((b) => b.getAttribute("aria-expanded") === "true").length,
    tags: root
        .querySelectorAll("[data-src-open]")
        .filter((t) => t.getAttribute("aria-expanded") === "true").length,
});

test("the breakdown holds one open disclosure: a row or a reveal, not both", () => {
    // A meal-level tag sits beside its row's button, so opening it closes that
    // row. Both are visible otherwise.
    const f = disclosureFixture();
    macrosApi.mealRowToggle(f.a.btn);
    expect(f.a.li.classes.has("open")).toBe(true);
    macrosApi.sourceToggle(f.a.tag);
    expect(f.a.btn.getAttribute("aria-expanded")).toBe("false");
    expect(f.a.items.hidden).toBe(true);
    expect(f.a.reveal.hidden).toBe(false);
    expect(f.a.tag.getAttribute("aria-expanded")).toBe("true");
    expect(expandedDisclosures(f.root)).toEqual({ rows: 0, tags: 1 });
});

test("an ingredient reveal stays inside its open row, which is its context", () => {
    // The ingredient's tag is inside the row's item list, so that row stays
    // open with it. Nothing else opens alongside.
    const f = disclosureFixture();
    macrosApi.mealRowToggle(f.a.btn);
    macrosApi.sourceToggle(f.a.ingTag);
    expect(f.a.btn.getAttribute("aria-expanded")).toBe("true");
    expect(f.a.items.hidden).toBe(false);
    expect(f.a.ingReveal.hidden).toBe(false);
    expect(f.a.reveal.hidden).toBe(true);
    expect(expandedDisclosures(f.root)).toEqual({ rows: 1, tags: 1 });
});

test("opening a reveal on another row closes the open row and its reveals", () => {
    const f = disclosureFixture();
    macrosApi.mealRowToggle(f.a.btn);
    macrosApi.sourceToggle(f.a.ingTag);
    macrosApi.sourceToggle(f.b.tag);
    expect(f.a.btn.getAttribute("aria-expanded")).toBe("false");
    expect(f.a.items.hidden).toBe(true);
    expect(f.a.ingReveal.hidden).toBe(true);
    expect(f.b.reveal.hidden).toBe(false);
    expect(expandedDisclosures(f.root)).toEqual({ rows: 0, tags: 1 });
});

test("opening a row closes any open reveal, and tapping an open tag closes it", () => {
    const f = disclosureFixture();
    macrosApi.sourceToggle(f.a.tag);
    macrosApi.mealRowToggle(f.b.btn);
    expect(f.a.reveal.hidden).toBe(true);
    expect(f.a.tag.getAttribute("aria-expanded")).toBe("false");
    expect(expandedDisclosures(f.root)).toEqual({ rows: 1, tags: 0 });
    macrosApi.sourceToggle(f.a.tag);
    expect(f.a.reveal.hidden).toBe(false);
    expect(expandedDisclosures(f.root)).toEqual({ rows: 0, tags: 1 });
    macrosApi.sourceToggle(f.a.tag);
    expect(f.a.reveal.hidden).toBe(true);
    expect(expandedDisclosures(f.root)).toEqual({ rows: 0, tags: 0 });
});

test("a tag and its reveal are native elements, so Enter and Space need no handler", async () => {
    const html = macrosApi.mealList(macroOf("fat_g"), rowsWithSources());
    const els = await elementsOf(html);
    for (const e of srcTags(els)) {
        if ("data-src-open" in e.attrs) expect(e.tag).toBe("button");
    }
    const js = await Bun.file(`${SRC}/shared/macros.js`).text();
    // no keydown branch for tags: the click the browser synthesises is enough
    expect(js).not.toMatch(/data-src-open[\s\S]{0,80}keydown/);
});

test("every template that reads the nutrient-sources key merges it through withNutrientSources", async () => {
    for (const name of ["nutrition-summary", "goal-progress", "meal-logged"]) {
        const html = await Bun.file(`${SRC}/templates/${name}.html`).text();
        expect(html).toContain('"nutrition-mcp.com/nutrient-sources"');
        expect(html).toContain("withNutrientSources(");
    }
});

test("every locale carries the source strings, with the {source} placeholder", () => {
    for (const [locale, dict] of Object.entries(WIDGET_STRINGS)) {
        const m = (dict as { macros: Record<string, unknown> }).macros;
        for (const k of [
            "sourceUsda",
            "sourceOff",
            "sourceUser",
            "sourceEst",
            "sourceMixed",
            "sourceRecordUsda",
            "sourceRecordOff",
            "sourceDataType",
            "sourceAria",
            "sourceDetailsAria",
        ]) {
            expect([locale, typeof m[k]]).toEqual([locale, "string"]);
        }
        expect([locale, m.sourceAria as string]).toEqual([
            locale,
            expect.stringContaining("{source}"),
        ]);
    }
});
