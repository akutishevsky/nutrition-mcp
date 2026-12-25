// What the meal-plan card says when it does and does not know whose plan it
// drew. get_meal_plan's frozen payload looks the same for the user's own plan
// and a partner's, whose logged meals are sent as [] because they are not
// shared; only `_meta` tells them apart, and some hosts drop it. The card must
// then never claim that nothing was eaten, nor say what is left.
//
// The assembled widget's script runs whole with a stub #root; only the
// `initWidget({…})` bootstrap is replaced, to keep its render().
import { describe, expect, test } from "bun:test";
import { mealPlanFixture, mealPlanMeta } from "../../scripts/harness-meal-plan";
import { WIDGET_STRINGS, WIDGET_STRINGS_EN } from "../../src/copy/widgets";
import { getWidgetHtml, PARTNER_META_KEY } from "../../src/widgets";

type Plan = ReturnType<typeof mealPlanFixture>;

const html = await getWidgetHtml("meal-plan");
const script = html.slice(
    html.lastIndexOf("<script>") + "<script>".length,
    html.lastIndexOf("</script>"),
);

function draw(plan: Plan, meta: unknown): string {
    const root = {
        innerHTML: "",
        addEventListener() {},
        querySelector: () => null,
    };
    // The last declaration of a name wins, so the bridge's own is never run.
    const factory = new Function(
        "document",
        "window",
        `${script}\n;function initWidget(c) { globalThis.__mealPlan = c; }`,
    );
    factory({ getElementById: () => root }, { addEventListener() {} });
    const g = globalThis as { __mealPlan?: { render: Function } };
    g.__mealPlan!.render(plan, meta);
    delete g.__mealPlan;
    return root.innerHTML;
}

const scenario = (mp: string, locale = "en") =>
    draw(mealPlanFixture(mp, locale), mealPlanMeta(mp));

const own = (name = "", added: string[] = []) => ({
    [PARTNER_META_KEY]: { v: 1, view: "own", name, added },
});

/** Text and accessible names, without the markup. */
function words(markup: string): string {
    const aria = [...markup.matchAll(/aria-label="([^"]*)"/g)].map((m) => m[1]);
    return [markup.replace(/<[^>]*>/g, " "), ...aria]
        .join(" | ")
        .replaceAll("&#39;", "'");
}

const EATEN_CLAIM = /eaten|\bleft\b|\bate\b/;

describe("meal plan whose owner is unknown (no _meta, nothing logged)", () => {
    test("claims nothing about eating, in text or aria", () => {
        const card = scenario("nometa");
        expect(words(card)).not.toMatch(EATEN_CLAIM);
        expect(card).not.toContain("mp-key");
        expect(card).toContain('<div class="ptitle">Meal plan</div>');
        expect(card).toContain("Chicken &amp; rice bowl");
        expect(card).toContain("910 kcal not planned");
        expect(card).toContain('aria-label="2 planned, 1,290 kcal of 2,200"');
    });

    test.each(Object.entries({ en: WIDGET_STRINGS_EN, ...WIDGET_STRINGS }))(
        "holds in %s",
        (locale, strings) => {
            const S = strings!.mealPlan;
            const plan = mealPlanFixture("nometa", locale);
            const unknown = words(draw(plan, null));
            const mine = words(draw(plan, own()));
            // "0 eaten" as this language's bar label starts or ends.
            const zeroEaten = S.barAria
                .split(/(?<=\})[,、，]|[,、，]/)[0]!
                .replace("{eaten}", "0");
            for (const claim of [zeroEaten, S.hintToday, ` ${S.keyEaten} `]) {
                expect(mine).toContain(claim);
                expect(unknown).not.toContain(claim);
            }
        },
    );

    test("an unusable payload counts as missing", () => {
        const plan = mealPlanFixture("nometa", "en");
        const missing = draw(plan, null);
        for (const p of [
            { v: 2, view: "own", name: "", added: [] },
            { v: 1, view: "partner", name: "", added: [] },
            { v: 1, view: "other", name: "Sam", added: [] },
            { v: 1, view: "own", added: [] },
            "own",
        ])
            expect(draw(plan, { [PARTNER_META_KEY]: p })).toBe(missing);
    });

    test("other _meta alone does not settle it", () => {
        const plan = mealPlanFixture("nometa", "en");
        const meta = {
            "nutrition-mcp.com/calorie-targets": { v: 1, days: {} },
        };
        expect(draw(plan, meta)).toBe(draw(plan, null));
    });

    test("an empty range names nobody", () => {
        const card = draw(mealPlanFixture("partner-empty", "en"), null);
        expect(words(card)).toContain("No meals planned for");
        expect(words(card)).not.toMatch(EATEN_CLAIM);
    });
});

test("a partner's goal that differs by weekday shows as its range", () => {
    const plan = mealPlanFixture("partner", "en");
    const meta = mealPlanMeta("partner") as Record<string, any>;
    const carbs = meta[PARTNER_META_KEY].goals.daily_carbs_g as number;
    const card = draw(plan, {
        ...meta,
        "nutrition-mcp.com/goal-targets": {
            v: 1,
            days: { [plan.start_date]: { carbs_g: carbs + 100 } },
        },
    });
    expect(words(card)).toContain(`Carbs ${carbs}–${carbs + 100} g`);
});

describe("meal plan known to be the user's own", () => {
    test("an empty partner name still marks the plan as own", () => {
        const card = draw(mealPlanFixture("nometa", "en"), own());
        expect(card).toContain('<div class="mp-key">');
        expect(card).toContain("910 kcal left");
        expect(card).toContain("2 planned · none eaten yet.");
        expect(card).toContain('aria-label="0 eaten, 2 planned, 1,290 kcal');
    });

    test("one logged meal settles it without _meta", () => {
        for (const mp of ["typical", "nogoal", "long"]) {
            const plan = mealPlanFixture(mp, "en");
            expect(draw(plan, null)).toBe(draw(plan, own()));
        }
        // Logged on a day other than today counts too.
        const plan = mealPlanFixture("nometa", "en");
        plan.days[2]!.logged = [
            {
                time: "09:00",
                meal_type: "snack",
                description: "Apple",
                calories: 80,
            },
        ];
        expect(draw(plan, null)).toContain('<div class="mp-key">');
    });

    test("no byline without a name", () => {
        const plan = mealPlanFixture("added", "en");
        expect(draw(plan, own("Sam", ["p2"]))).toContain("added by Sam");
        expect(draw(plan, own("", ["p2"]))).not.toContain("added by");
    });
});

describe("a partner's plan", () => {
    test("keeps its own wording", () => {
        const card = scenario("partner");
        expect(card).toContain("Sam&#39;s meal plan");
        expect(card).toContain("isn&#39;t shared");
        expect(card).not.toContain("mp-key");
        expect(words(card)).not.toMatch(/\d eaten|\bleft\b/);
    });
});
