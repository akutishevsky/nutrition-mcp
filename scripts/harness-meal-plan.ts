// get_meal_plan's structuredContent for the widget harness (?mp=). The
// typical week is the one the widget was designed on
// (.design-ref/meal-plan-round1): today has two meals logged and two planned,
// Tuesday is planned past the goal, Wednesday and Saturday have no plan and
// Thursday has one meal so far.

import { PARTNER_META_KEY } from "../src/widgets.js";

type Meal = {
    time: string;
    meal_type: string | null;
    description: string;
    calories: number;
};
type Planned = Meal & { id: string };
type Day = {
    date: string;
    logged: Meal[];
    planned: Planned[];
    logged_calories: number;
    projected_calories: number;
    over: Array<{ nutrient: string; value: number; goal: number }>;
};

const m = (
    time: string,
    meal_type: string,
    description: string,
    calories: number,
): Meal => ({ time, meal_type, description, calories });

let nextId = 1;
const p = (
    time: string,
    meal_type: string,
    description: string,
    calories: number,
): Planned => ({
    id: `p${nextId++}`,
    ...m(time, meal_type, description, calories),
});

function day(
    date: string,
    logged: Meal[],
    planned: Planned[],
    over: Day["over"] = [],
): Day {
    const sum = (xs: Meal[]) => xs.reduce((n, x) => n + x.calories, 0);
    return {
        date,
        logged,
        planned,
        logged_calories: sum(logged),
        projected_calories: sum(logged) + sum(planned),
        over,
    };
}

function shift(date: string, days: number): string {
    const t = new Date(`${date}T12:00:00Z`);
    t.setUTCDate(t.getUTCDate() + days);
    return t.toISOString().slice(0, 10);
}

const TODAY = "2026-12-07";

function typicalDays(longNames: boolean): Day[] {
    return [
        day(
            TODAY,
            [
                m("08:10", "breakfast", "Overnight oats with berries", 420),
                m("10:40", "snack", "Flat white", 120),
            ],
            [
                p("13:00", "lunch", "Chicken & rice bowl", 610),
                p("19:30", "dinner", "Salmon, potatoes and greens", 680),
            ],
        ),
        day(
            shift(TODAY, 1),
            [],
            [
                p("08:00", "breakfast", "Greek yogurt with granola", 380),
                p(
                    "13:00",
                    "lunch",
                    longNames
                        ? "Leftover slow-cooked beef chili with black beans, rice, sour cream and a big handful of coriander"
                        : "Leftover beef chili",
                    650,
                ),
                p("16:30", "snack", "Dark chocolate, 4 squares", 210),
                p("19:30", "dinner", "Pizza night: margherita, half", 1050),
            ],
            [
                { nutrient: "fat_g", value: 90, goal: 70 },
                { nutrient: "saturated_fat_g", value: 40.4, goal: 20 },
                { nutrient: "sugar_g", value: 56, goal: 45 },
                { nutrient: "sodium_mg", value: 3380, goal: 2300 },
            ],
        ),
        day(
            shift(TODAY, 3),
            [],
            [p("13:00", "lunch", "Chicken & rice bowl", 610)],
        ),
        day(
            shift(TODAY, 4),
            [],
            [
                p("08:10", "breakfast", "Overnight oats with berries", 420),
                p("13:00", "lunch", "Red lentil soup with bread", 450),
                p("20:00", "dinner", "Sushi set, 12 pieces", 780),
            ],
        ),
        day(
            shift(TODAY, 6),
            [],
            [
                p(
                    "18:00",
                    "dinner",
                    "Sunday roast chicken with vegetables",
                    920,
                ),
                p("19:30", "snack", "Apple crumble with custard", 430),
            ],
        ),
    ];
}

/** A month of plans: every day but Sundays, three or four meals each. */
function monthDays(): Day[] {
    const out: Day[] = [];
    for (let i = 0; i < 31; i++) {
        if (i % 7 === 6) continue;
        const planned = [
            p("08:00", "breakfast", "Porridge with banana", 380 + (i % 3) * 40),
            p("13:00", "lunch", "Chicken wrap", 560 + (i % 4) * 50),
            p("19:00", "dinner", "Pasta with tomato sauce", 720 + (i % 5) * 60),
        ];
        if (i % 3 === 0)
            planned.push(
                p("16:00", "afternoon_snack", "Apple and peanut butter", 260),
            );
        out.push(day(shift(TODAY, i), [], planned));
    }
    return out;
}

/** The result's `_meta`: "partner" and "partner-empty" are a partner's plan,
 *  "added" the user's own with two meals the partner put on it, "nometa" a host
 *  that drops `_meta`, and every other scenario the user's own with no partner. */
export function mealPlanMeta(scenario: string) {
    const goals = {
        daily_protein_g: 120,
        daily_carbs_g: 220,
        daily_fat_g: 70,
    };
    switch (scenario) {
        case "partner":
        case "partner-empty":
            return {
                [PARTNER_META_KEY]: {
                    v: 1,
                    view: "partner",
                    name: "Sam",
                    added: scenario === "partner" ? ["p2", "p7"] : [],
                    goals,
                },
            };
        case "added":
            return {
                [PARTNER_META_KEY]: {
                    v: 1,
                    view: "own",
                    name: "Sam",
                    added: ["p2", "p7"],
                },
            };
        case "nometa":
            return null;
        default:
            return {
                [PARTNER_META_KEY]: { v: 1, view: "own", name: "", added: [] },
            };
    }
}

export function mealPlanFixture(scenario: string, locale: string) {
    nextId = 1;
    const base = {
        locale,
        start_date: TODAY,
        end_date: shift(TODAY, 6),
        today: TODAY,
        calorie_goal: 2200 as number | null,
    };
    switch (scenario) {
        case "empty":
            return { ...base, calorie_goal: null, days: [] };
        // A partner's plan: no logged meals reach it, and only carbs and fat
        // can be over. "nometa" is that same result without the `_meta` that
        // says whose it is.
        case "partner":
        case "nometa":
            return {
                ...base,
                days: typicalDays(false).map((d) => ({
                    ...day(d.date, [], d.planned),
                    over: d.over.filter((o) => o.nutrient === "fat_g"),
                })),
            };
        case "partner-empty":
            return { ...base, days: [] };
        case "nogoal":
            return {
                ...base,
                calorie_goal: null,
                days: typicalDays(false).map((d) => ({ ...d, over: [] })),
            };
        case "long":
            return { ...base, days: typicalDays(true) };
        case "month":
            return { ...base, end_date: shift(TODAY, 30), days: monthDays() };
        default:
            return { ...base, days: typicalDays(false) };
    }
}
