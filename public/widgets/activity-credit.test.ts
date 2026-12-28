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
    addEventListener() {},
    contains: () => false,
};
// Just enough of a browser for the scripts to load and render() to run.
const g = globalThis as { document?: unknown; window?: unknown };
const previous = { document: g.document, window: g.window };
g.document = {
    getElementById: () => fakeRoot,
    addEventListener() {},
    querySelector: () => null,
    activeElement: null,
};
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
        gauge: {
            glab: string;
            aria: string;
            over: boolean;
            basePct?: number | null;
        };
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
             hero(V) { return nvHeroHtml(V, { open: false, sel: null }); },
             // The opened calories panel's header (shared/nutrients.js).
             panel(V) { return nvPanelHtml(V, { sel: "calories" }, false); },
             SAMPLE,
         };`,
    );
    return factory() as {
        draw: (data: unknown, meta: unknown) => View;
        hero: (V: View) => string;
        panel: (V: View) => string;
        SAMPLE: Record<string, unknown>;
    };
}

// Markup stripped and no-break spaces (the cards' number/unit joiner) read
// as plain ones.
const plain = (html: string) =>
    html.replace(/<[^>]+>/g, "").replace(/[\u00a0\u202f]/g, " ");

test("trends keeps the same daily target for intake and net, with credit applied only to net", async () => {
    const head = await script("trends");
    const draw = new Function(`${head}
        const data=SAMPLE.data;
        const days=data.days.slice(-7);
        const targets={};
        const activity=[];
        for (const [index,day] of days.entries()){
            targets[day.date]=index===0?2500:2000;
            day.calories=targets[day.date]+400;
            day.meal_count=1;
            activity.push({date:day.date,burned_kcal:500,credited_kcal:400});
        }
        STATE.model=buildModel(data,{"nutrition-mcp.com/calorie-targets":{v:1,days:targets},"nutrition-mcp.com/activity":{v:1,days:activity}});
        const stat=key=>statOf(DEF.find(def=>def[0]===key),{n:7,endsToday:false});
        return [stat("calories"),stat("net")];`);
    const [intake, net] = draw();
    expect(intake.targets).toEqual(net.targets);
    expect(net.targets).toEqual([2500, 2000, 2000, 2000, 2000, 2000, 2000]);
    expect(intake.onT).toBe(0);
    expect(net.onT).toBe(7);
});

test("trends judge each day against its own macro target and limit", async () => {
    const head = await script("trends");
    const draw = new Function(`${head}
        const data=SAMPLE.data;
        const days=data.days.slice(-7);
        const targets={};
        for (const [index,day] of days.entries()){
            day.meal_count=1;
            targets[day.date]={carbs_g:index===0?350:250,caffeine_mg:index===0?0:200,water_ml:index===0?3000:2000};
            day.carbs_g=targets[day.date].carbs_g;
            day.caffeine_mg=100;
        }
        STATE.model=buildModel(data,{"nutrition-mcp.com/goal-targets":{v:1,days:targets}});
        const stat=key=>statOf(DEF.find(def=>def[0]===key),{n:7,endsToday:false});
        return ["carbs","caffeine","water","calories"].map(stat);`);
    const [carbs, caffeine, water, calories] = draw();
    expect(carbs.targets).toEqual([350, 250, 250, 250, 250, 250, 250]);
    expect(carbs.onT).toBe(7);
    // 0 is a real limit: the first day is over it, the other six are under.
    expect(caffeine.targets[0]).toBe(0);
    expect(caffeine.onT).toBe(6);
    expect(caffeine.overN).toBe(1);
    expect(water.targets.slice(0, 2)).toEqual([3, 2]);
    expect(calories.targets).toBeNull();
});

describe("meal-logged card", async () => {
    const { draw, hero, panel, SAMPLE } = await card("meal-logged");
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

    // The segments drawn on the arc, in order.
    const parts = (html: string) =>
        [...html.matchAll(/class="gpart (\w+)"[^>]*? d="([^"]*)"/g)].map(
            (m) => ({ cls: m[1]!, d: m[2]! }),
        );

    test("the track and both labels use only the credited portion", () => {
        const html = hero(draw(data, META));
        // One whole track; the credit is a segment on it like the intake's.
        expect(html).toContain('class="gtrk"');
        expect(parts(html).map((p) => p.cls)).toEqual([
            "gwas",
            "gnow",
            "gcredit",
        ]);
        expect(
            html.match(/<span class="gcredit-label">\+ 400 active<\/span>/g),
        ).toHaveLength(2);
        const ja = hero(draw({ ...data, locale: "ja" }, META));
        expect(ja).toContain('<span class="gcredit-label">+ 活動 400</span>');
    });

    test("the gauge uses Saturday's resolved goal even if the host drops activity metadata", () => {
        const date = "2026-07-25";
        const saturday = {
            ...data,
            date,
            goals: { ...data.goals, calories: 2500 },
            totals: { ...data.totals, calories: 1640 },
        };
        const v = draw(saturday, {
            [ACTIVITY]: {
                v: 1,
                days: [{ date, burned_kcal: 600, credited_kcal: 300 }],
            },
        });
        expect(plain(v.hero.gauge.glab)).toBe("of 2,500 + 300 active");
        expect(v.hero.gauge.basePct).toBeCloseTo(89.29);
        expect(plain(v.hero.deltaHtml)).toContain("1,160 kcal left");
        expect(hero(v)).toContain("gpart gcredit");

        const fallback = draw(saturday, null);
        expect(plain(fallback.hero.gauge.glab)).toBe("of 2,500 kcal");
        expect(plain(fallback.hero.deltaHtml)).toContain("860 kcal left");
        expect(hero(fallback)).not.toContain("credit");
    });

    test("a burn with zero credit renders exactly like no activity", () => {
        const zero = {
            [ACTIVITY]: {
                v: 1,
                days: [{ date: DAY, burned_kcal: 500, credited_kcal: 0 }],
            },
        };
        const html = hero(draw(data, zero));
        expect(html).toBe(hero(draw(data, {})));
        expect(html).not.toContain("gcredit");
        expect(html).not.toContain("gpart");
    });

    test("the credit segment is whole and the same shape however much was eaten", () => {
        const at = (calories: number) =>
            hero(draw({ ...data, totals: { ...data.totals, calories } }, META));
        const credit = (html: string) =>
            parts(html).find((p) => p.cls === "gcredit")!.d;
        // Short of the base, into the credit, over both.
        expect(credit(at(1990))).toBe(credit(at(900)));
        expect(credit(at(2100))).toBe(credit(at(900)));
        expect(credit(at(2600))).toBe(credit(at(900)));
        // The same commands as a meal's segment between two others.
        const shape = (d: string) => d.replace(/[^A-Z]/g, "");
        const now = parts(at(1200)).find((p) => p.cls === "gnow")!;
        expect(shape(credit(at(900)))).toBe(shape(now.d));
        expect(at(1990)).not.toContain("in-credit");
        expect(at(2100)).toContain("in-credit");
        // The goal was already used up before this 600 kcal meal.
        expect(parts(at(2700)).map((p) => p.cls)).toEqual(["gwas", "gcredit"]);
    });

    // The day's gauge when this meal added `meal` of its `calories`.
    const added = (calories: number, meal: number, meta: unknown = META) =>
        hero(
            draw(
                {
                    ...data,
                    totals: { ...data.totals, calories },
                    logged_meal: { ...data.logged_meal, calories: meal },
                },
                meta,
            ),
        );
    const drawn = (html: string) => parts(html).map((p) => p.cls);

    test("a 0 kcal meal draws no segment of its own", () => {
        // Short of the goal, barely started, into the credit, over both.
        for (const eaten of [900, 1, 2100, 2600]) {
            expect(drawn(added(eaten, 0))).toEqual(["gwas", "gcredit"]);
            // As without credit: what was eaten before, and no meal arc.
            const noCredit = added(eaten, 0, {});
            expect(noCredit).toContain('class="gpre"');
            expect(noCredit).not.toContain('class="gadd"');
        }
        expect(drawn(added(0, 0))).toEqual(["gcredit"]);
    });

    test("a small meal keeps its segment until the goal is used up", () => {
        for (const eaten of [900, 1990]) {
            expect(drawn(added(eaten, 1))).toEqual(["gwas", "gnow", "gcredit"]);
        }
    });

    test("extreme goals, credits and totals draw finite segments", () => {
        for (const [goal, credit, calories] of [
            [2000, 1, 1990],
            [1, 3000, 900],
            [2000, 400, 600],
            [2000, 400, 1],
            [2000, 400, 0],
        ] as const) {
            const html = hero(
                draw(
                    {
                        ...data,
                        goals: { ...data.goals, calories: goal },
                        totals: { ...data.totals, calories },
                        logged_meal: {
                            ...data.logged_meal,
                            calories: Math.min(600, calories),
                        },
                    },
                    {
                        [ACTIVITY]: {
                            v: 1,
                            days: [
                                {
                                    date: DAY,
                                    burned_kcal: credit,
                                    credited_kcal: credit,
                                },
                            ],
                        },
                    },
                ),
            );
            expect(parts(html).at(-1)!.cls).toBe("gcredit");
            expect(html).not.toContain("NaN");
        }
    });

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
        expect(hero(v)).toContain("gpart gcredit");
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
    const { draw, hero, panel, SAMPLE } = await card("nutrition-summary");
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
        // The credit is tinted in both labels; the gaps here mean meals, so
        // the track stays whole.
        const html = hero(v);
        expect(
            html.match(/<span class="gcredit-label">\+ 400 active<\/span>/g),
        ).toHaveLength(2);
        expect(html).not.toContain("gpart");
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

    test("range widget averages daily targets while a host without metadata gets the default", () => {
        const input = {
            ...range(1900),
            logged_days: 2,
            days: [{ ...day, date: "2026-07-25" }, day],
        };
        const meta = {
            ...META,
            "nutrition-mcp.com/calorie-targets": {
                v: 1,
                days: { "2026-07-25": 2500, [DAY]: 2000 },
            },
        };
        expect(plain(draw(input, meta).hero.gauge.glab)).toBe(
            "avg/day of 2,250 + 200 active",
        );
        expect(plain(draw(input, META).hero.gauge.glab)).toBe(
            "avg/day of 2,000 + 200 active",
        );
    });

    test("a range reads each nutrient against the mean of its days' own goals", () => {
        const input = {
            ...range(1900),
            logged_days: 2,
            goals: { calories: 2000, carbs_g: 250, protein_g: 120 },
            days: [{ ...day, date: "2026-07-25" }, day],
        };
        const meta = {
            "nutrition-mcp.com/goal-targets": {
                v: 1,
                days: {
                    "2026-07-25": { carbs_g: 350 },
                    [DAY]: { carbs_g: 250 },
                },
            },
        };
        const goalsOf = (m: unknown) =>
            (draw(input, m) as unknown as { goal: Record<string, number> })
                .goal;
        expect(goalsOf(meta)).toMatchObject({ carbs_g: 300, protein_g: 120 });
        expect(goalsOf({})).toMatchObject({ carbs_g: 250 });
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

    test("Chinese past-day captions put the budget comparison before the amount", () => {
        const render = new Function(
            "data",
            "meta",
            `${head}
             setLocale("zh");
             const day = buildDay(data, meta);
             const rows = gpRows(day);
             return rowHtml(rows.find(r => r.key === "calories"), 0, false, day, rows, new Set());`,
        );
        const html = render(data, META);
        expect(plain(html)).toContain("低于预算 500 千卡");
        expect(html).toMatch(/aria-label="[^"]*低于预算 500\s千卡/);
    });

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

describe("digest card", async () => {
    const head = await script("digest");
    const dg = new Function(
        `${head}
         return {
             // One calories block (day gauge or range bars) for a payload,
             // with an optional selected bar.
             block(data, meta, bar) {
                 setLocale("en");
                 ST = freshState(data, readMeta(meta, data));
                 ST.bar = bar == null ? null : bar;
                 const c = ctx();
                 return c.isDay ? gaugeBlock(c) : rangeBlock(c);
             },
             page(data, meta) {
                 setLocale("en");
                 ST = freshState(data, readMeta(meta, data));
                 return html();
             },
             SAMPLE,
             SAMPLE_META,
         };`,
    )() as {
        block: (data: unknown, meta: unknown, bar?: number) => string;
        page: (data: unknown, meta: unknown) => string;
        SAMPLE: Record<string, unknown>;
        SAMPLE_META: Record<string, Record<string, unknown>>;
    };
    const KEY = "nutrition-mcp.com/digest";
    const base = dg.SAMPLE_META[KEY]!;
    const baseCal = base.calories as Record<string, unknown>;
    // The sample day: 2,310 kcal eaten against a 2,200 kcal goal.
    const day = (credit?: number) => ({
        [KEY]: {
            ...base,
            calories:
                credit == null
                    ? baseCal
                    : { ...baseCal, credit, status: "ok", over_days: 0 },
        },
    });
    const aria = (out: string) =>
        plain(
            /class="gw[^"]*" role="group" aria-label="([^"]*)"/.exec(out)![1]!,
        );
    const glab = (out: string) =>
        plain(/<span class="glab num">(.*?)<\/span>/.exec(out)![1]!);
    const delta = (out: string) =>
        plain(/<div class="gdelta num">(.*?)<\/div>/.exec(out)![1]!);

    test("day: compares the food with the goal plus the day's credit", () => {
        const out = dg.block(dg.SAMPLE, day(400));
        expect(glab(out)).toBe("of 2,200 + 400 active");
        expect(delta(out)).toBe("You finished 290 kcal under your goal");
        expect(out).not.toMatch(/class="gw[^"]* over/);
        const a = aria(out);
        expect(a).toContain("2,310 of 2,600 kcal");
        expect(a).toContain("89% of goal.");
        expect(a).toContain(
            "That is the 2,200 kcal goal plus 400 kcal credited from activity.",
        );
    });

    test("day: unchanged without activity", () => {
        for (const meta of [day(), day(0)]) {
            const out = dg.block(dg.SAMPLE, meta);
            expect(glab(out)).toBe("of 2,200 kcal");
            expect(delta(out)).toBe("You finished 110 kcal over your goal");
            expect(out).toMatch(/class="gw[^"]* over/);
            const a = aria(out);
            expect(a).toContain("2,310 of 2,200 kcal");
            expect(a).not.toContain("credited from activity");
        }
    });

    // Three logged days, 2,000 kcal goal: 2,800 (600 credited), 2,600 (no
    // activity), 1,600 (600 credited). Average credit over the logged days:
    // 400 a day.
    const rangeMeta = (value: number, credit?: number) => ({
        [KEY]: {
            ...base,
            period: "last_3_days",
            mode: "range",
            start_date: "2026-10-21",
            end_date: "2026-10-23",
            days_in_range: 3,
            logged_days: 3,
            meals: [],
            calories: {
                value,
                goal: 2000,
                ...(credit == null ? {} : { credit }),
                status: "ok",
                met_days: 1,
                over_days: 2,
                under_days: 0,
                prev_avg: null,
                prev_days: 3,
            },
            days: [
                ["2026-10-21", 2800, 600, "over"],
                ["2026-10-22", 2600, 0, "over"],
                ["2026-10-23", 1600, 600, "under"],
            ].map(([date, calories, c, status]) => ({
                date,
                logged: true,
                calories,
                meal_count: 2,
                status,
                water_ml: null,
                meals: [],
                ...(credit == null || !c ? {} : { credit: c }),
            })),
        },
    });
    const rangeData = { ...dg.SAMPLE, period: "last_3_days" };
    const csub = (out: string) =>
        plain(/<div class="csub num"><b[^>]*>(.*?)<\/b>/.exec(out)![1]!);
    const zone = (out: string) =>
        plain(/<i class="lgz"><\/i>(.*?)<\/span>/.exec(out)![1]!);
    const popSub = (out: string) =>
        plain(
            /<div class="pop bpop[^"]*">.*?<span class="num">(.*?)<\/span>/.exec(
                out,
            )![1]!,
        );

    const ylabel = (out: string) => {
        const m =
            /<div class="cyl"[^>]*><span class="num" style="bottom:([\d.]+)%">(.*?)<\/span>/.exec(
                out,
            )!;
        return { at: m[1], text: plain(m[2]!) };
    };
    const ticks = (out: string) =>
        [
            ...out.matchAll(
                /<span class="ctrk">(<i class="ccr" style="bottom:([\d.]+)%">)?/g,
            ),
        ].map((m) => m[2] ?? null);

    test("range: the average is read against the goal plus the average credit", () => {
        const under = dg.block(rangeData, rangeMeta(2333, 400));
        expect(csub(under)).toBe(
            "67 kcal under your 2,000 kcal goal + 400 active",
        );
        // The band is the goal as set; each credited day has its own tick.
        expect(zone(under)).toBe(
            "Target zone 1,800–2,000 kcal, raised by each day’s active credit",
        );
        // Line, band and y-label stay at the goal as set, as without
        // activity (scale: 2,800 × 1.12 = 3,136).
        expect(ylabel(under)).toEqual({ at: "63.78", text: "2,000" });
        expect(under).toContain('<div class="cgoal" style="bottom:63.78%">');
        expect(ylabel(dg.block(rangeData, rangeMeta(2333)))).toEqual(
            ylabel(under),
        );
        // Ticks at 2,000 + 600 on the two credited days only, so the 2,800
        // bar reads over its own goal and the 1,600 bar under it.
        expect(ticks(under)).toEqual(["82.91", null, "82.91"]);
        expect(ticks(dg.block(rangeData, rangeMeta(2333)))).toEqual([
            null,
            null,
            null,
        ]);
        const over = dg.block(rangeData, rangeMeta(2500, 400));
        expect(csub(over)).toBe(
            "100 kcal over your 2,000 kcal goal + 400 active",
        );
        const on = dg.block(rangeData, rangeMeta(2400, 400));
        expect(csub(on)).toBe("right on your 2,000 kcal goal + 400 active");
    });

    test("range: a day's popover is over that day's own goal + credit", () => {
        const meta = rangeMeta(2333, 400);
        expect(popSub(dg.block(rangeData, meta, 0))).toBe(
            "2,800 kcal · 2 meals · 200 over",
        );
        expect(popSub(dg.block(rangeData, meta, 1))).toBe(
            "2,600 kcal · 2 meals · 600 over",
        );
    });

    test("range: unchanged without activity", () => {
        const out = dg.block(rangeData, rangeMeta(2333));
        expect(csub(out)).toBe("333 kcal over your 2,000 kcal goal");
        expect(zone(out)).toBe("Target zone 1,800–2,000 kcal");
        expect(popSub(dg.block(rangeData, rangeMeta(2333), 0))).toBe(
            "2,800 kcal · 2 meals · 800 over",
        );
    });

    test("fallback (no _meta) renders as before", () => {
        const data = {
            ...dg.SAMPLE,
            averages: { calories: 2310 },
            goals: { calories: 2200 },
        };
        const out = dg.block(data, {});
        expect(glab(out)).toBe("of 2,200 kcal");
        expect(aria(out)).not.toContain("credited from activity");
        expect(plain(dg.page(data, {}))).toContain("of 2,200 kcal");
        const range = dg.block(
            {
                ...data,
                period: "last_7_days",
                days_in_range: 7,
                logged_days: 3,
            },
            {},
        );
        expect(csub(range)).toBe("110 kcal over your 2,200 kcal goal");
    });

    // End to end: the server's real computeDigest output, credit and all,
    // drawn by the real card, so the two halves cannot drift apart on the
    // DigestMeta contract (calories.credit, days[].credit).
    describe("fed by computeDigest", async () => {
        const { computeDigest } = await import("../../src/digest");
        const NOW = new Date("2026-10-24T14:40:00Z");
        let seq = 0;
        const eaten = (date: string, calories: number) => ({
            id: `m${++seq}`,
            user_id: "u",
            logged_at: `${date}T12:00:00.000Z`,
            meal_type: "lunch",
            description: "Soup",
            calories,
            protein_g: 30,
            carbs_g: 60,
            fat_g: 15,
            fiber_g: 8,
            sugar_g: 5,
            added_sugar_g: 0,
            saturated_fat_g: 2,
            trans_fat_g: 0,
            sodium_mg: 600,
            alcohol_g: null,
            caffeine_mg: null,
            notes: null,
            idempotency_key: null,
            saved_meal_id: null,
        });
        const goals = {
            user_id: "u",
            daily_calories: 2000,
            daily_protein_g: 120,
            updated_at: "",
        };
        const digest = (
            period: "yesterday" | "last_7_days",
            meals: ReturnType<typeof eaten>[],
            credit?: Map<string, number>,
        ) => {
            const r = computeDigest({
                period,
                now: NOW,
                tz: "UTC",
                meals: meals as never,
                water: [],
                weights: [],
                latestWeight: null,
                items: new Map(),
                goals: goals as never,
                alcohol: null,
                weightUnit: "kg",
                locale: "en",
                ...(credit ? { credit } : {}),
            });
            return { data: r.structured, meta: { [KEY]: r.meta } };
        };

        test("a day: 2,100 eaten, 400 credited → under the goal plus credit", () => {
            const d = digest(
                "yesterday",
                [eaten("2026-10-23", 2100)],
                new Map([["2026-10-23", 400]]),
            );
            const out = dg.block(d.data, d.meta);
            expect(glab(out)).toBe("of 2,000 + 400 active");
            expect(delta(out)).toBe("You finished 300 kcal under your goal");
            // The frozen structuredContent still carries intake and the goal as set.
            expect(d.data.averages.calories).toBe(2100);
            expect(d.data.goals.calories).toBe(2000);
        });

        test("the same day without activity is over, as before", () => {
            const d = digest("yesterday", [eaten("2026-10-23", 2100)]);
            const out = dg.block(d.data, d.meta);
            expect(glab(out)).toBe("of 2,000 kcal");
            expect(delta(out)).toBe("You finished 100 kcal over your goal");
        });

        test("a range averages only the logged days' own credit", () => {
            // Logged: 2,300 with 400 credited, 1,900 with none. 600 credited on
            // a day with nothing logged is left out: (400 + 0) / 2 = 200.
            const d = digest(
                "last_7_days",
                [eaten("2026-10-20", 2300), eaten("2026-10-21", 1900)],
                new Map([
                    ["2026-10-20", 400],
                    ["2026-10-22", 600],
                ]),
            );
            const out = dg.block(d.data, d.meta);
            expect(csub(out)).toBe(
                "100 kcal under your 2,000 kcal goal + 200 active",
            );
        });
    });
});

describe("daily rebalance metadata", () => {
    test("requires matching date, effective goal and credit, with at least 100 kcal after credit", async () => {
        const head = await script("nutrition-summary");
        const valid = new Function(`${head}\nreturn validRebalance;`)();
        const p = {
            v: 1,
            validFrom: Date.now() - 60000,
            expiresAt: Date.now() + 60000,
            offer: true,
            date: DAY,
            start: "2026-07-25",
            end: "2026-07-31",
            revision: "00000000-0000-4000-8000-000000000001",
            intake: 2400,
            credit: 400,
            goal: 1900,
            difference: 100,
            fingerprint: "a".repeat(64),
            skipped: [],
            saved: 0,
            stale: false,
            reason: null,
            limits: { cap_kcal: 125, floor_kcal: 1750 },
            total: 100,
            available: 100,
            rows: [{ date: "2026-07-27", base: 1900, cap: 125, saved: 0 }],
        };
        expect(valid(p, DAY, 2400, 1900, 400)).toBe(true);
        expect(
            valid({ ...p, intake: 2399, difference: 99 }, DAY, 2399, 1900, 400),
        ).toBe(false);
        expect(
            valid(
                { ...p, intake: 2401, difference: 101 },
                DAY,
                2401,
                1900,
                400,
            ),
        ).toBe(true);
        expect(valid({ ...p, skipped: [p.start] }, DAY, 2400, 1900, 400)).toBe(
            true,
        );
        expect(valid(p, DAY, 2400, 1900, 0)).toBe(false);
        const paused = {
            ...p,
            goal: 0,
            difference: 0,
            reason: "changed",
            offer: false,
            stale: true,
            total: 0,
            available: 0,
            saved: 35,
            rows: [{ date: "2026-07-27", base: 0, cap: 0, saved: 35 }],
        };
        expect(valid(paused, DAY, 2400, 0, 400)).toBe(true);
        expect(valid({ ...paused, reason: "floor" }, DAY, 2400, 0, 400)).toBe(
            false,
        );
        expect(
            valid(
                { ...p, saved: 130, rows: [{ ...p.rows[0], saved: 130 }] },
                DAY,
                2400,
                1900,
                400,
            ),
        ).toBe(false);
        for (const bad of [
            null,
            { ...p, date: "2026-07-25" },
            { ...p, revision: "bad" },
            { ...p, fingerprint: "bad" },
            { ...p, validFrom: Date.now() + 1000 },
            { ...p, expiresAt: Date.now() },
            { ...p, total: 99, available: 99 },
            { ...p, skipped: [DAY] },
            { ...p, skipped: [p.start, p.start] },
            { ...p, goal: 2000 },
            { ...p, available: 2 },
            { ...p, rows: [...p.rows, ...p.rows] },
        ])
            expect(valid(bad, DAY, 2400, 1900, 400)).toBe(false);
    });
});

// A saved plan for DAY, as the summary's `_meta` carries it.
const REBALANCE = "nutrition-mcp.com/calorie-rebalance";
const REVISION = "00000000-0000-4000-8000-000000000001";
const savedPlan = () => ({
    v: 1,
    validFrom: Date.now() - 60000,
    expiresAt: Date.now() + 60000,
    offer: false,
    date: DAY,
    start: "2026-07-25",
    end: "2026-07-31",
    revision: REVISION,
    fingerprint: "a".repeat(64),
    intake: 1500,
    credit: 0,
    goal: 1900,
    difference: -400,
    skipped: [],
    saved: 100,
    stale: false,
    reason: "covered",
    limits: { cap_kcal: 125, floor_kcal: 1750 },
    total: 0,
    available: 0,
    rows: [{ date: "2026-07-27", base: 1900, cap: 125, saved: 100 }],
});
/** An offer on 100 kcal over, with nothing saved yet. */
const offeredPlan = () => ({
    ...savedPlan(),
    intake: 2000,
    difference: 100,
    offer: true,
    reason: null,
    saved: 0,
    total: 100,
    available: 100,
    rows: [{ date: "2026-07-27", base: 1900, cap: 125, saved: 0 }],
});
type PlanBlock = {
    innerHTML: string;
    onclick: (e: unknown) => Promise<void>;
};
const press = (block: PlanBlock, rb: string) =>
    block.onclick({ target: { closest: () => ({ dataset: { rb } }) } });
/** A tools/call host whose every change succeeds with a new revision. */
const receipts = (action: string) => ({
    callTool: async () => ({
        _meta: {
            [REBALANCE]: {
                v: 1,
                action,
                revision: REVISION.replace(/1$/, "2"),
            },
        },
    }),
});

/** Runs `paint` with a DOM for the plan panel; returns the panels it made. */
function withPlanDom(paint: () => void): PlanBlock[] {
    const made: PlanBlock[] = [];
    const doc = g.document as { createElement?: unknown };
    const { createElement } = doc;
    const realTimeout = globalThis.setTimeout;
    doc.createElement = () => {
        const block = {
            innerHTML: "",
            classList: { toggle() {} },
            remove() {},
            querySelector: () => ({ focus() {} }),
            querySelectorAll: () => [],
            onclick: async (_: unknown) => {},
        };
        made.push(block);
        return block;
    };
    // The midnight expiry timer would outlive the test.
    globalThis.setTimeout = (() => 0) as unknown as typeof setTimeout;
    try {
        paint();
    } finally {
        doc.createElement = createElement;
        globalThis.setTimeout = realTimeout;
    }
    return made;
}
/** A painted card: which panel it holds, and whether its hero is hidden. */
function planRoot() {
    const hero = { hidden: false };
    const root = {
        hero,
        panel: null as PlanBlock | null,
        insertBefore(block: PlanBlock) {
            root.panel = block;
        },
        querySelector: (sel: string) => (sel === ".gcard" ? hero : null),
    };
    return root;
}

test("a saved plan is never titled as unchanged goals", async () => {
    const head = await script("nutrition-summary");
    const { mountRebalance, T } = new Function(
        `${head}\nsetLocale("en");\nreturn {mountRebalance,T};`,
    )();
    const S = T.rebalance;
    const revision = REVISION;
    const base = savedPlan();
    const mount = (p: Record<string, unknown>, api = {}) => {
        const q = { ...base, ...p };
        const [block] = withPlanDom(() =>
            mountRebalance(planRoot(), api, q, DAY, q.intake, q.goal, q.credit),
        );
        return block!;
    };
    const title = (b: { innerHTML: string }) =>
        /<h2[^>]*>([^<]*)</.exec(b.innerHTML)?.[1];
    expect(title(mount({}))).toBe(S.confirmed);
    expect(title(mount({ stale: true }))).toBe(S.review);

    const over = {
        intake: 2000,
        difference: 100,
        offer: true,
        stale: true,
        reason: null,
        total: 100,
        available: 100,
    };
    const card = mount(over, {
        callTool: async () => ({
            _meta: {
                "nutrition-mcp.com/calorie-rebalance": {
                    v: 1,
                    action: "dismiss",
                    revision: revision.replace(/1$/, "2"),
                },
            },
        }),
    });
    expect(title(card)).toBe(S.review);
    await card.onclick({
        target: { closest: () => ({ dataset: { rb: "keep" } }) },
    });
    expect(title(card)).toBe(S.confirmed);
    expect(card.innerHTML).not.toContain('data-rb="keep"');
});

test("painting the same result again keeps what the plan panel saved", async () => {
    const head = await script("nutrition-summary");
    const { mountRebalance, T } = new Function(
        `${head}\nsetLocale("en");\nreturn {mountRebalance,T};`,
    )();
    const S = T.rebalance;
    const plan = offeredPlan();
    // Each paint gets its own copy, as a host's event carries one.
    const paint = (p: typeof plan, api: unknown) => {
        const root = planRoot();
        const made = withPlanDom(() =>
            mountRebalance(
                root,
                api,
                structuredClone(p),
                DAY,
                p.intake,
                p.goal,
                p.credit,
            ),
        );
        return { root, made };
    };
    const api = receipts("dismiss");
    const first = paint(plan, api);
    const panel = first.made[0]!;
    expect(first.root.panel).toBe(panel);
    expect(panel.innerHTML).toContain('data-rb="keep"');
    await press(panel, "keep");
    expect(panel.innerHTML).toContain(S.kept);
    expect(panel.innerHTML).not.toContain("data-rb");

    const again = paint(plan, api);
    expect(again.made).toEqual([]);
    expect(again.root.panel).toBe(panel);
    expect(again.root.hero.hidden).toBe(false);
    expect(panel.innerHTML).toContain(S.kept);

    // A new summary has a new revision, and starts from its own `_meta`.
    const next = paint({ ...plan, revision: REVISION.replace(/1$/, "3") }, api);
    expect(next.made).toHaveLength(1);
    expect(next.root.panel!.innerHTML).toContain('data-rb="keep"');

    // Past the account's midnight nothing goes back in.
    expect(paint({ ...plan, expiresAt: Date.now() }, api).root.panel).toBe(
        null,
    );
});

test("the plan panel appears when the result was painted before the host answered", async () => {
    const { getWidgetHtml } = await import("../../src/widgets");
    const html = await getWidgetHtml("nutrition-summary");
    const js = html.slice(
        html.lastIndexOf("<script>") + "<script>".length,
        html.lastIndexOf("</script>"),
    );
    const boot = js.indexOf("initWidget({");
    // The template's own bootstrap, with the bridge swapped for a capture.
    const start = () =>
        new Function(`${js.slice(0, boot)}
            let __config;
            nvMount = () => {};
            initWidget = (c) => { __config = c; };
            ${js.slice(boot)}
            return { config: __config, SAMPLE };`)() as {
            config: {
                render(data: unknown, meta: unknown): void;
                onReady(api: unknown): void;
            };
            SAMPLE: { days: Record<string, unknown>[] };
        };
    const plan = offeredPlan();
    const doc = g.document as { getElementById: unknown };
    const { getElementById } = doc;
    const run = (canCallTools: boolean, end = DAY) => {
        const { config, SAMPLE } = start();
        const root = Object.assign(planRoot(), {
            innerHTML: "",
            classList: fakeRoot.classList,
        });
        doc.getElementById = () => root;
        const data = {
            ...SAMPLE,
            locale: "en",
            start_date: DAY,
            end_date: end,
            days: [{ ...SAMPLE.days[0], date: DAY, calories: plan.intake }],
            goals: { calories: plan.goal },
            averages: { calories: plan.intake },
            days_in_range: 1,
        };
        try {
            withPlanDom(() => config.render(data, { [REBALANCE]: plan }));
            const early = root.panel;
            withPlanDom(() => config.onReady({ canCallTools }));
            return { early, late: root.panel };
        } finally {
            doc.getElementById = getElementById;
        }
    };
    const ready = run(true);
    expect(ready.early).toBeNull();
    expect(ready.late?.innerHTML).toContain('data-rb="preview"');
    // A host that cannot save, or a range, never gets it.
    expect(run(false).late).toBeNull();
    expect(run(true, "2026-07-27").late).toBeNull();
});

test("rebalance uses the account day and treats model context as best effort", async () => {
    const head = await script("nutrition-summary");
    const { currentPlanDay, reportPlanToModel } = new Function(
        `${head}\nreturn {currentPlanDay,reportPlanToModel};`,
    )();
    const validFrom = Date.parse("2026-03-07T18:30:00Z"),
        expiresAt = Date.parse("2026-03-08T18:30:00Z");
    const p = { validFrom, expiresAt };
    expect(currentPlanDay(p, validFrom - 1)).toBe(false);
    expect(currentPlanDay(p, validFrom)).toBe(true);
    expect(currentPlanDay(p, expiresAt - 1)).toBe(true);
    expect(currentPlanDay(p, expiresAt)).toBe(false);
    const seen: string[] = [];
    const result = { content: [{ type: "text", text: "Active dated goals" }] };
    await reportPlanToModel(
        {
            updateModelContext: (text: string) => {
                seen.push(text);
                throw Error("unsupported");
            },
        },
        result,
    );
    await reportPlanToModel(
        {
            updateModelContext: async () => {
                throw Error("refused");
            },
        },
        result,
    );
    await reportPlanToModel({}, result);
    expect(seen).toEqual(["Active dated goals"]);
});
