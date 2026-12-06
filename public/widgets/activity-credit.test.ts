// Issue #270: the calorie cards ignored credited activity. With a 2,000 kcal
// goal, 500 kcal burned at 80% credit and 1,900 kcal eaten, the server's own
// text says net intake 1,500, 500 under the goal; the meal card said 100 left.
// The cards now compare the food with the goal plus the day's credit, and
// name the credit beside the unchanged goal ("of 2,000 + 400 active").
//
// The real assembled widget scripts are run up to their bootstrap, with the
// DOM mount swapped for a capture, so these check the view model each card
// would draw rather than copies of its arithmetic.
import { test, expect, describe, afterAll } from "bun:test";

const ACTIVITY = "nutrition-mcp.com/activity";
const DAY = "2026-07-26"; // a past day: no "today" wording, stable output
const META = {
    [ACTIVITY]: {
        v: 1,
        days: [{ date: DAY, burned_kcal: 500, credited_kcal: 400 }],
    },
};

const fakeRoot = {
    innerHTML: "",
    classList: { add() {}, remove() {}, toggle() {} },
    querySelector: () => null,
};
// Just enough of a browser for the scripts to load and render() to run.
const g = globalThis as { document?: unknown; window?: unknown };
const previous = { document: g.document, window: g.window };
g.document = { getElementById: () => fakeRoot, addEventListener() {} };
g.window = {
    addEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {} }),
};
afterAll(() => {
    g.document = previous.document;
    g.window = previous.window;
});

async function script(key: string) {
    const { getWidgetHtml } = await import("../../src/widgets");
    const html = await getWidgetHtml(key);
    const s = html.slice(
        html.lastIndexOf("<script>") + "<script>".length,
        html.lastIndexOf("</script>"),
    );
    const boot = s.indexOf("initWidget({");
    if (boot === -1) throw new Error(`${key}: bootstrap not found`);
    return s.slice(0, boot);
}

type View = {
    hero: {
        deltaHtml: string;
        stats: {
            label: string;
            value: string;
            small: string;
            over?: boolean;
        }[];
        gauge: { glab: string; aria: string; over: boolean };
    };
};

/** A card's render(), with nvMount capturing the view instead of drawing. */
async function card(key: string) {
    const head = await script(key);
    const factory = new Function(
        `${head}
         let __view = null;
         nvMount = (root, V) => { __view = V; };
         return {
             draw(data, meta) { __view = null; render(data, meta); return __view; },
             // The opened calories panel's header (shared/nutrients.js).
             panel(V) { return nvPanelHtml(V, { sel: "calories" }, false); },
             SAMPLE,
         };`,
    );
    return factory() as {
        draw: (data: unknown, meta: unknown) => View;
        panel: (V: View) => string;
        SAMPLE: Record<string, unknown>;
    };
}

// Markup stripped and no-break spaces (the cards' number/unit joiner) read
// as plain ones.
const plain = (html: string) =>
    html.replace(/<[^>]+>/g, "").replace(/[\u00a0\u202f]/g, " ");

describe("meal-logged card", async () => {
    const { draw, panel, SAMPLE } = await card("meal-logged");
    const data = {
        ...SAMPLE,
        date: DAY,
        action: "updated",
        locale: "en",
        has_goals: true,
        goals: { ...(SAMPLE.goals as object), calories: 2000 },
        totals: { ...(SAMPLE.totals as object), calories: 1900 },
        logged_meal: { ...(SAMPLE.logged_meal as object), calories: 600 },
    };

    test("counts the day's credited activity in what is left", () => {
        const v = draw(data, META);
        expect(plain(v.hero.deltaHtml)).toContain("500 kcal left that day");
        expect(plain(v.hero.gauge.glab)).toBe("of 2,000 + 400 active");
        expect(v.hero.gauge.over).toBe(false);
        const left = v.hero.stats[2]!;
        expect(plain(left.value)).toBe("500");
        expect(plain(v.hero.stats[1]!.small)).toBe("/ 2,000 + 400 active");
        // The aria states the figure compared with, then names its parts.
        expect(plain(v.hero.gauge.aria)).toBe(
            "1,900 of 2,400 kcal that day, 79% of goal, 500 kcal left. That is the 2,000 kcal goal plus 400 kcal credited from activity.",
        );
        // The opened calories panel shows the goal with its credit, never
        // the sum as if it were the goal.
        const head = plain(panel(v));
        expect(head).toContain("1,900 / 2,000 + 400 active · 500 kcal left");
        expect(head).not.toContain("2,400");
    });

    test("is unchanged without activity", () => {
        const v = draw(data, {});
        expect(plain(v.hero.deltaHtml)).toContain("100 kcal left that day");
        expect(plain(v.hero.gauge.glab)).toBe("of 2,000 kcal");
        expect(plain(v.hero.stats[2]!.value)).toBe("100");
        expect(plain(v.hero.gauge.aria)).not.toContain("activity");
        expect(plain(panel(v))).toContain("1,900 / 2,000 kcal · 100 kcal left");
    });

    test("activity on another day does not count", () => {
        const v = draw(data, {
            [ACTIVITY]: {
                v: 1,
                days: [
                    {
                        date: "2026-07-25",
                        burned_kcal: 500,
                        credited_kcal: 400,
                    },
                ],
            },
        });
        expect(plain(v.hero.deltaHtml)).toContain("100 kcal left that day");
    });

    test("over the goal even with the credit is still over, by the net", () => {
        const v = draw(
            { ...data, totals: { ...data.totals, calories: 2600 } },
            META,
        );
        expect(v.hero.gauge.over).toBe(true);
        expect(plain(v.hero.deltaHtml)).toContain("200 kcal over that day");
    });

    test("a malformed payload is ignored", () => {
        for (const bad of [
            { v: 2, days: META[ACTIVITY].days },
            {
                v: 1,
                days: [{ date: DAY, burned_kcal: 500, credited_kcal: -4 }],
            },
            {
                v: 1,
                days: [
                    { date: "26/07/2026", burned_kcal: 5, credited_kcal: 4 },
                ],
            },
            "x",
        ]) {
            const v = draw(data, { [ACTIVITY]: bad });
            expect(plain(v.hero.deltaHtml)).toContain("100 kcal left that day");
        }
    });
});

describe("nutrition-summary card, one day", async () => {
    const { draw, panel, SAMPLE } = await card("nutrition-summary");
    const day = {
        ...(SAMPLE.days as Record<string, unknown>[])[0],
        date: DAY,
        calories: 1900,
    };
    const data = {
        ...SAMPLE,
        start_date: DAY,
        end_date: DAY,
        days_in_range: 1,
        logged_days: 1,
        goals: { ...(SAMPLE.goals as object), calories: 2000 },
        averages: { ...(SAMPLE.averages as object), calories: 1900 },
        days: [day],
    };

    test("counts the day's credited activity in what is left", () => {
        const v = draw(data, META);
        expect(plain(v.hero.deltaHtml)).toContain("500 kcal left that day");
        expect(plain(v.hero.gauge.glab)).toBe("of 2,000 + 400 active");
        expect(plain(v.hero.stats[0]!.small)).toBe("/ 2,000 + 400 active");
        expect(plain(v.hero.stats[1]!.value)).toBe("500");
        expect(plain(panel(v))).toContain(
            "1,900 / 2,000 + 400 active · 500 kcal left",
        );
    });

    // A range averages intake over its logged days (get_nutrition_summary's
    // averages), so the credit is averaged the same way: only logged days'
    // own credit, over the logged days. Activity on a day with nothing
    // logged cannot offset food eaten on another day.
    const range = (calories: number) => ({
        ...data,
        start_date: "2026-07-20",
        end_date: DAY,
        days_in_range: 7,
        logged_days: 1,
        averages: { ...(SAMPLE.averages as object), calories },
        days: [{ ...day, calories }],
    });
    const act = (days: [string, number][]) => ({
        [ACTIVITY]: {
            v: 1,
            days: days.map(([date, c]) => ({
                date,
                burned_kcal: c,
                credited_kcal: c,
            })),
        },
    });

    test("a range counts the logged days' own credit, averaged over them", () => {
        const v = draw(
            range(1900),
            act([
                ["2026-07-22", 300],
                [DAY, 400],
            ]),
        );
        expect(plain(v.hero.gauge.glab)).toBe("avg/day of 2,000 + 400 active");
        expect(plain(v.hero.deltaHtml)).toContain("500 kcal under goal");
    });

    test("a range is not let off by activity on days with nothing logged", () => {
        const v = draw(
            range(2200),
            act([
                ["2026-07-20", 400],
                ["2026-07-21", 400],
                ["2026-07-22", 400],
            ]),
        );
        expect(v.hero.gauge.over).toBe(true);
        expect(plain(v.hero.gauge.glab)).toBe("avg/day of 2,000 kcal");
        expect(plain(v.hero.deltaHtml)).toContain("200 kcal over goal");
    });

    test("is unchanged without activity", () => {
        const v = draw(data, {});
        expect(plain(v.hero.deltaHtml)).toContain("100 kcal left that day");
        expect(plain(v.hero.gauge.glab)).toBe("of 2,000 kcal");
    });
});

describe("goal-progress card", async () => {
    const head = await script("goal-progress");
    const gp = new Function(
        `${head}
         return { buildDay, gpRows, rowText, goalsList, SAMPLE };`,
    )() as {
        buildDay: (data: unknown, meta: unknown) => unknown;
        gpRows: (day: unknown) => {
            key: string;
            t: number;
            g: number;
            st: string;
            base?: number;
            credit?: number;
        }[];
        rowText: (
            r: unknown,
            today: boolean,
        ) => { pv: string; pw: string; sec: string };
        goalsList: (rows: unknown[]) => string;
        SAMPLE: Record<string, unknown>;
    };
    const data = {
        ...gp.SAMPLE,
        date: DAY,
        goals: { ...(gp.SAMPLE.goals as object), calories: 2000 },
        totals: { ...(gp.SAMPLE.totals as object), calories: 1900 },
    };
    const cal = (meta: unknown) =>
        gp.gpRows(gp.buildDay(data, meta)).find((r) => r.key === "calories")!;

    test("judges calories against the goal plus the day's credit", () => {
        const r = cal(META);
        expect(r).toMatchObject({ t: 1900, g: 2400, base: 2000, credit: 400 });
        expect(r.st).toBe("ok");
        const txt = gp.rowText(r, false);
        expect(plain(txt.pv)).toBe("500 kcal");
        expect(plain(txt.sec)).toBe("1,900 of 2,000 kcal + 400 kcal active");
        expect(plain(gp.goalsList([r]))).toBe("2,000 kcal + 400 kcal active");
    });

    test("is unchanged without activity", () => {
        const r = cal({});
        expect(r).toMatchObject({ t: 1900, g: 2000 });
        expect(r.credit).toBeUndefined();
        expect(plain(gp.rowText(r, false).pv)).toBe("100 kcal");
        expect(plain(gp.rowText(r, false).sec)).toBe("1,900 of 2,000 kcal");
    });
});
