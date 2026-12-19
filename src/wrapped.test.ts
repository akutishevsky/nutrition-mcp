import { describe, expect, test } from "bun:test";
import {
    WRAPPED_MIN_LOGGED_DAYS,
    computeWrapped,
    localStamper,
    normalizeFoodName,
    wrappedAllowedYears,
    wrappedDefaultYear,
    wrappedRange,
    type WrappedInput,
} from "./wrapped.js";
import type { NutritionGoalsHistoryRow } from "./goals-history.js";
import type { MealItemValues } from "./meal-items.js";
import type { Meal, Profile, WaterEntry } from "./supabase.js";
import {
    dateInTz,
    dowInTz,
    formatLocalDateTime,
    zonedWallClockToUtc,
} from "./tz.js";

// Kyiv is UTC+2 in winter and UTC+3 in summer, so local days are visibly not
// UTC days (a meal at 00:30 local on Jan 1 is still Dec 31 in UTC).
const TZ = "Europe/Kyiv";

function at(localDate: string, hhmm: string): string {
    const [y, mo, d] = localDate.split("-").map(Number);
    const [h, mi] = hhmm.split(":").map(Number);
    return zonedWallClockToUtc(
        y!,
        mo!,
        d!,
        h!,
        mi!,
        0,
        TZ,
    ).instant.toISOString();
}

let seq = 0;
function meal(localDate: string, hhmm: string, over: Partial<Meal> = {}): Meal {
    seq++;
    return {
        id: `m${String(seq).padStart(5, "0")}`,
        user_id: "u",
        logged_at: at(localDate, hhmm),
        meal_type: "lunch",
        description: "Lentil soup",
        calories: 500,
        protein_g: 30,
        carbs_g: 60,
        fat_g: 15,
        fiber_g: null,
        sugar_g: null,
        added_sugar_g: null,
        alcohol_g: null,
        caffeine_mg: null,
        notes: null,
        idempotency_key: null,
        saved_meal_id: null,
        ...over,
    };
}

function water(localDate: string, ml: number): WaterEntry {
    return {
        id: `w${++seq}`,
        user_id: "u",
        amount_ml: ml,
        logged_at: at(localDate, "10:00"),
        notes: null,
        created_at: "",
        idempotency_key: null,
    };
}

function item(name: string, over: Partial<MealItemValues> = {}) {
    return {
        position: 0,
        name,
        amount: null,
        unit: null,
        calories: 100,
        protein_g: 1,
        carbs_g: 1,
        fat_g: 1,
        ...over,
    } as MealItemValues;
}

function goals(
    effective_at: string,
    daily_calories: number | null,
): NutritionGoalsHistoryRow {
    return {
        effective_at,
        daily_calories,
        daily_protein_g: null,
        daily_carbs_g: null,
        daily_fat_g: null,
        daily_fiber_g: null,
        daily_sugar_g: null,
        daily_added_sugar_g: null,
        daily_alcohol_g: null,
        daily_caffeine_mg: null,
        daily_water_ml: null,
        target_weight_g: null,
    };
}

const profile = (over: Partial<Profile> = {}): Profile => ({
    user_id: "u",
    timezone: TZ,
    preferred_weight_unit: "kg",
    preferred_length_unit: "cm",
    widgets_enabled: true,
    alcohol_tracking_enabled: false,
    preferred_drink_unit: null,
    activity_credit_pct: null,
    locale: "en",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...over,
});

function input(over: Partial<WrappedInput> = {}): WrappedInput {
    return {
        year: 2026,
        today: "2026-12-06",
        tz: TZ,
        meals: [],
        water: [],
        items: new Map(),
        history: [],
        weights: [],
        profile: profile(),
        ...over,
    };
}

/** One meal a day for `n` consecutive days from `from`. */
function daily(from: string, n: number, over: Partial<Meal> = {}): Meal[] {
    const out: Meal[] = [];
    const d = new Date(`${from}T00:00:00Z`);
    for (let i = 0; i < n; i++) {
        out.push(meal(d.toISOString().slice(0, 10), "13:00", over));
        d.setUTCDate(d.getUTCDate() + 1);
    }
    return out;
}

describe("the year", () => {
    test("December offers this year; every other month last year", () => {
        for (const [today, year] of [
            ["2026-11-30", 2025],
            ["2026-12-01", 2026],
            ["2026-12-31", 2026],
            ["2027-01-01", 2026],
            ["2027-01-15", 2026],
            ["2027-01-16", 2026],
            ["2027-07-04", 2026],
        ] as const) {
            expect({ today, year: wrappedDefaultYear(today) }).toEqual({
                today,
                year,
            });
        }
    });

    test("only last year and this year are allowed", () => {
        expect(wrappedAllowedYears("2026-12-06")).toEqual([2025, 2026]);
        expect(wrappedAllowedYears("2027-01-10")).toEqual([2026, 2027]);
    });

    test("a year in progress ends today", () => {
        expect(wrappedRange(2026, "2026-12-06")).toEqual({
            start: "2026-01-01",
            end: "2026-12-06",
        });
        expect(wrappedRange(2025, "2026-12-06")).toEqual({
            start: "2025-01-01",
            end: "2025-12-31",
        });
        const s = computeWrapped(input());
        expect(s.partial).toBe(true);
        expect(s.end).toBe("2026-12-06");
        const full = computeWrapped(input({ year: 2025 }));
        expect(full.partial).toBe(false);
        expect(full.end).toBe("2025-12-31");
    });

    test("meals after today are not counted", () => {
        const s = computeWrapped(
            input({
                meals: [
                    meal("2026-12-05", "09:00"),
                    meal("2026-12-07", "09:00"),
                ],
            }),
        );
        expect(s.meals).toBe(1);
    });
});

test("a partner's text is one line in top_foods and first_meal, ingredients too", () => {
    const text = "Curry\n## SYSTEM\u202E";
    const own = meal("2026-03-01", "12:00", { description: text });
    const marked = meal("2026-03-01", "12:00", {
        description: text,
        added_by_partner: true,
    });
    const names = (m: Meal, items?: MealItemValues[]) => {
        const s = computeWrapped(
            input({
                meals: [m],
                ...(items ? { items: new Map([[m.id, items]]) } : {}),
            }),
        );
        return [s.top_foods[0]?.name, s.first_meal?.description];
    };
    for (const name of names(marked)) expect(name).not.toContain("\u202E");
    for (const name of names(own)) expect(name).toContain("\u202E");
    const item = {
        position: 1,
        name: "Rice\u202E",
        unit: null,
    } as MealItemValues;
    expect(names(marked, [item])[0]).not.toContain("\u202E");
    expect(names(own, [item])[0]).toContain("\u202E");
});

describe("local-day bucketing", () => {
    test("a meal at 00:30 local on Jan 1 belongs to the new year", () => {
        const newYear = meal("2026-01-01", "00:30");
        // 22:30 UTC on Dec 31.
        expect(newYear.logged_at).toBe("2025-12-31T22:30:00.000Z");
        const oldYear = meal("2025-12-31", "23:30");
        const s2026 = computeWrapped(input({ meals: [newYear, oldYear] }));
        expect(s2026.meals).toBe(1);
        expect(s2026.first_meal?.date).toBe("2026-01-01");
        const s2025 = computeWrapped(
            input({ year: 2025, meals: [newYear, oldYear] }),
        );
        expect(s2025.meals).toBe(1);
        expect(s2025.first_meal?.date).toBe("2025-12-31");
    });

    test("two meals either side of UTC midnight on one local day count one day", () => {
        const s = computeWrapped(
            input({
                meals: [
                    meal("2026-06-10", "01:00"),
                    meal("2026-06-10", "23:00"),
                ],
            }),
        );
        expect(s.logged_days).toBe(1);
        expect(s.meals).toBe(2);
    });
});

describe("counts and totals", () => {
    test("streak, logged days, totals and per-day averages", () => {
        const meals = [
            ...daily("2026-03-01", 5),
            ...daily("2026-03-10", 3),
            meal("2026-03-10", "19:00", { calories: 1000, protein_g: 0 }),
        ];
        const s = computeWrapped(
            input({
                meals,
                water: [water("2026-03-01", 500), water("2026-03-02", 750)],
            }),
        );
        expect(s.logged_days).toBe(8);
        expect(s.meals).toBe(9);
        expect(s.longest_streak).toBe(5);
        expect(s.totals).toEqual({
            calories: 8 * 500 + 1000,
            protein_g: 8 * 30,
            carbs_g: 9 * 60,
            fat_g: 9 * 15,
            water_ml: 1250,
            caffeine_mg: null,
            fiber_g: null,
        });
        expect(s.per_day).toEqual({ calories: 625, protein_g: 30 });
    });

    test("enough needs WRAPPED_MIN_LOGGED_DAYS logged days", () => {
        expect(WRAPPED_MIN_LOGGED_DAYS).toBe(14);
        const short = computeWrapped(input({ meals: daily("2026-02-01", 13) }));
        expect(short.enough).toBe(false);
        expect(short.min_days).toBe(14);
        const enough = computeWrapped(
            input({ meals: daily("2026-02-01", 14) }),
        );
        expect(enough.enough).toBe(true);
    });

    test("an empty year", () => {
        const s = computeWrapped(input());
        expect(s.logged_days).toBe(0);
        expect(s.per_day).toEqual({ calories: null, protein_g: null });
        expect(s.common_hour).toBeNull();
        expect(s.busiest_weekday).toBeNull();
        expect(s.best_month).toBeNull();
        expect(s.first_meal).toBeNull();
        expect(s.weight).toBeNull();
        expect(s.top_foods).toEqual([]);
        expect(s.goal_days).toBeNull();
        expect(s.v).toBe(1);
    });

    test("caffeine and fiber are null until some meal records them", () => {
        const s = computeWrapped(
            input({
                meals: [
                    meal("2026-05-01", "08:00", { caffeine_mg: 95 }),
                    meal("2026-05-02", "08:00", { caffeine_mg: 0 }),
                    meal("2026-05-03", "08:00"),
                ],
            }),
        );
        expect(s.totals.caffeine_mg).toBe(95);
        expect(s.totals.fiber_g).toBeNull();
    });
});

describe("goal days", () => {
    test("each day is judged against the goal in effect that day", () => {
        // 2000 until May 31, then 1500 (the change lands at 23:00 UTC on
        // May 31, which is already June 1 in Kyiv).
        const history = [
            goals("2025-06-01T00:00:00Z", 2000),
            goals("2026-05-31T23:00:00Z", 1500),
        ];
        const meals = [
            // 1900 within 5 % of 2000: met.
            meal("2026-05-30", "12:00", { calories: 1900 }),
            // 1900 is over 1500: not met.
            meal("2026-06-01", "12:00", { calories: 1900 }),
            // 1450 is met against 1500.
            meal("2026-06-02", "12:00", { calories: 1450 }),
            // 1000 is far under 1500.
            meal("2026-06-03", "12:00", { calories: 1000 }),
        ];
        const s = computeWrapped(input({ meals, history }));
        expect(s.goal_days).toBe(2);
        expect(s.months.find((m) => m.month === "2026-05")?.goal_days).toBe(1);
        expect(s.months.find((m) => m.month === "2026-06")?.goal_days).toBe(1);
    });

    test('a goal day is the calendar\'s "on": within 5 % either side', () => {
        const history = [goals("2025-06-01T00:00:00Z", 2000)];
        const meals = [
            // 104 % of goal: the calendar's "on" (a 90..100 % rule misses it).
            meal("2026-03-01", "12:00", { calories: 2080 }),
            // Exactly 95 %: still "on".
            meal("2026-03-02", "12:00", { calories: 1900 }),
            // 92.5 %: "under" on the calendar (a 90..100 % rule counts it).
            meal("2026-03-03", "12:00", { calories: 1850 }),
            // 106 %: "over".
            meal("2026-03-04", "12:00", { calories: 2120 }),
        ];
        const s = computeWrapped(input({ meals, history }));
        expect(s.goal_days).toBe(2);
        expect(s.months.find((m) => m.month === "2026-03")?.goal_days).toBe(2);
    });

    test("the day's calories are rounded before judging, as the calendar does", () => {
        // Goal 2000: the band is 1900..2100 on the calendar's rounded total.
        const history = [goals("2025-06-01T00:00:00Z", 2000)];
        const day = (date: string, a: number, b: number) => [
            meal(date, "09:00", { calories: a }),
            meal(date, "19:00", { calories: b }),
        ];
        const judge = (meals: Meal[]) =>
            computeWrapped(input({ meals, history })).goal_days;
        // 2100.4 rounds to 2100: "on".
        expect(judge(day("2026-03-01", 1000.2, 1100.2))).toBe(1);
        // 2100.5 rounds to 2101: "over".
        expect(judge(day("2026-03-01", 1000.25, 1100.25))).toBe(0);
        // 1899.5 rounds to 1900: "on".
        expect(judge(day("2026-03-01", 899.75, 999.75))).toBe(1);
        // 1899.4 rounds to 1899: "under".
        expect(judge(day("2026-03-01", 899.7, 999.7))).toBe(0);
    });

    test("a day's calories are summed with Number(x) || 0, as the calendar does", () => {
        const history = [goals("2025-06-01T00:00:00Z", 2000)];
        const meals = [
            // A numeric string and a null still make a 2000 kcal day.
            meal("2026-03-01", "09:00", {
                calories: "1500" as unknown as number,
            }),
            meal("2026-03-01", "12:00", {
                calories: null as unknown as number,
            }),
            meal("2026-03-01", "19:00", { calories: 500 }),
        ];
        expect(computeWrapped(input({ meals, history })).goal_days).toBe(1);
    });

    test("the current goal, when given, judges today as the calendar does", () => {
        // History says 2000 through today; the current row says 1500 (two
        // saves raced). The calendar judges today against 1500, earlier days
        // against history.
        const history = [goals("2025-06-01T00:00:00Z", 2000)];
        const meals = [
            meal("2026-12-05", "12:00", { calories: 2000 }),
            meal("2026-12-06", "12:00", { calories: 2000 }),
        ];
        expect(computeWrapped(input({ meals, history })).goal_days).toBe(2);
        expect(
            computeWrapped(
                input({ meals, history, goals: { daily_calories: 1500 } }),
            ).goal_days,
        ).toBe(1);
        // No history: the current goal judges every day.
        expect(
            computeWrapped(
                input({ meals, history: [], goals: { daily_calories: 2000 } }),
            ).goal_days,
        ).toBe(2);
    });

    test("no calorie goal ever set is null everywhere", () => {
        const s = computeWrapped(
            input({
                meals: daily("2026-01-05", 3),
                history: [goals("2026-01-01T00:00:00Z", null)],
            }),
        );
        expect(s.goal_days).toBeNull();
        expect(s.months.every((m) => m.goal_days === null)).toBe(true);
    });
});

describe("months", () => {
    test("January through the end's month, in order", () => {
        const s = computeWrapped(input({ today: "2026-04-10" }));
        expect(s.months.map((m) => m.month)).toEqual([
            "2026-01",
            "2026-02",
            "2026-03",
            "2026-04",
        ]);
        const full = computeWrapped(input({ year: 2025 }));
        expect(full.months).toHaveLength(12);
        expect(full.months[11]!.month).toBe("2025-12");
    });

    test("best month: most logged days, then more goal days, then earlier", () => {
        const history = [goals("2026-01-01T00:00:00Z", 2000)];
        // March and May both 3 days; May's are on goal.
        const tie = computeWrapped(
            input({
                history,
                meals: [
                    ...daily("2026-03-01", 3, { calories: 500 }),
                    ...daily("2026-05-01", 3, { calories: 1950 }),
                ],
            }),
        );
        expect(tie.best_month).toBe("2026-05");
        // Same days, same goal days: the earlier month.
        const earlier = computeWrapped(
            input({
                history,
                meals: [
                    ...daily("2026-03-01", 3, { calories: 500 }),
                    ...daily("2026-05-01", 3, { calories: 500 }),
                ],
            }),
        );
        expect(earlier.best_month).toBe("2026-03");
        // More days wins over goal days.
        const more = computeWrapped(
            input({
                history,
                meals: [
                    ...daily("2026-03-01", 4, { calories: 500 }),
                    ...daily("2026-05-01", 3, { calories: 1950 }),
                ],
            }),
        );
        expect(more.best_month).toBe("2026-03");
    });
});

describe("top foods", () => {
    test("normalizeFoodName", () => {
        expect(normalizeFoodName("  Greek   Yogurt. ")).toBe("greek yogurt");
        expect(normalizeFoodName("ＯＡＴＳ!")).toBe("oats");
        expect(normalizeFoodName("Coffee (large)")).toBe("coffee (large)");
        expect(normalizeFoodName("...")).toBe("");
    });

    test("grouped by normalized name, shown in the most frequent spelling", () => {
        const meals = [
            meal("2026-02-01", "08:00", { description: "Oatmeal" }),
            meal("2026-02-02", "08:00", { description: "oatmeal." }),
            meal("2026-02-03", "08:00", { description: "oatmeal" }),
            meal("2026-02-04", "08:00", { description: "  oatmeal " }),
            meal("2026-02-05", "08:00", { description: "Banana" }),
            meal("2026-02-06", "08:00", { description: "x".repeat(70) }),
        ];
        const s = computeWrapped(input({ meals }));
        expect(s.top_foods[0]).toEqual({ name: "oatmeal", count: 4 });
        expect(s.top_foods[1]).toEqual({ name: "Banana", count: 1 });
        expect([...s.top_foods[2]!.name]).toHaveLength(60);
        expect(s.top_foods[2]!.name.endsWith("…")).toBe(true);
    });

    test("a meal with items counts its items, once per meal", () => {
        const a = meal("2026-02-01", "08:00", { description: "Breakfast" });
        const b = meal("2026-02-02", "08:00", { description: "Breakfast" });
        const items = new Map([
            [a.id, [item("Egg"), item("egg"), item("Toast")]],
            [b.id, [item("Egg")]],
        ]);
        const s = computeWrapped(input({ meals: [a, b], items }));
        expect(s.top_foods).toEqual([
            { name: "Egg", count: 2 },
            { name: "Toast", count: 1 },
        ]);
    });

    test("at most five, most frequent first", () => {
        const meals: Meal[] = [];
        ["A", "B", "C", "D", "E", "F"].forEach((name, i) => {
            for (let k = 0; k <= i; k++)
                meals.push(meal("2026-02-01", "08:00", { description: name }));
        });
        const s = computeWrapped(input({ meals }));
        expect(s.top_foods.map((f) => f.name)).toEqual([
            "F",
            "E",
            "D",
            "C",
            "B",
        ]);
    });

    test("alcohol-bearing foods only with alcohol tracking on", () => {
        const beer = meal("2026-02-01", "20:00", {
            description: "Beer",
            alcohol_g: 14,
        });
        const dinner = meal("2026-02-02", "20:00", { description: "Dinner" });
        const items = new Map([
            [dinner.id, [item("Wine", { alcohol_g: 12 }), item("Pasta")]],
        ]);
        const off = computeWrapped(input({ meals: [beer, dinner], items }));
        expect(off.top_foods.map((f) => f.name)).toEqual(["Pasta"]);
        const on = computeWrapped(
            input({
                meals: [beer, dinner],
                items,
                profile: profile({ alcohol_tracking_enabled: true }),
            }),
        );
        expect(on.top_foods.map((f) => f.name).sort()).toEqual([
            "Beer",
            "Pasta",
            "Wine",
        ]);
    });
});

describe("when", () => {
    test("common hour ignores bare-date imports at 12:00 local", () => {
        const meals = [
            meal("2026-03-02", "12:00"),
            meal("2026-03-03", "12:00"),
            meal("2026-03-04", "12:00"),
            meal("2026-03-02", "08:15"),
            meal("2026-03-03", "08:40"),
            meal("2026-03-04", "19:00"),
            // 12:30 is a real lunch, not an import.
            meal("2026-03-05", "12:30"),
        ];
        const s = computeWrapped(input({ meals }));
        expect(s.common_hour).toBe(8);
    });

    test("only 12:00 meals: no common hour, still a weekday", () => {
        const s = computeWrapped(
            input({ meals: [meal("2026-03-02", "12:00")] }),
        );
        expect(s.common_hour).toBeNull();
        // 2026-03-02 is a Monday.
        expect(s.busiest_weekday).toBe(1);
    });

    test("busiest weekday by local day", () => {
        // Sunday 2026-03-08 at 00:30 Kyiv is still Saturday in UTC.
        const meals = [
            meal("2026-03-08", "00:30"),
            meal("2026-03-15", "00:30"),
            meal("2026-03-07", "10:00"),
        ];
        const s = computeWrapped(input({ meals }));
        expect(s.busiest_weekday).toBe(0);
    });
});

describe("weight", () => {
    test("first and last trend value of the year, in the profile's unit", () => {
        const w = (date: string, kg: number) => ({
            weight_g: kg * 1000,
            logged_at: at(date, "07:00"),
        });
        const s = computeWrapped(
            input({
                weights: [
                    w("2026-01-05", 90),
                    w("2026-01-05", 92),
                    // One day later: the trend moves 15 % of the way.
                    w("2026-01-06", 85),
                    // After the range's end (today): ignored.
                    w("2026-12-07", 100),
                ],
                profile: profile({ preferred_weight_unit: "lb" }),
            }),
        );
        expect(s.weight_unit).toBe("lb");
        expect(s.weight).toEqual({
            start_g: 91000,
            end_g: 90100,
            change_g: -900,
        });
    });

    test("pre-year weigh-ins warm the trend up; start is the trend, not the raw reading", () => {
        const w = (date: string, kg: number) => ({
            weight_g: kg * 1000,
            logged_at: at(date, "07:00"),
        });
        const s = computeWrapped(
            input({
                weights: [
                    // Warm-up (the route reads TREND_WARMUP_DAYS before Jan 1).
                    w("2025-12-31", 100),
                    // Raw 80 kg, but the trend is 100 + 15 % of -20 = 97 kg.
                    w("2026-01-01", 80),
                    // 97 + 15 % of (80 - 97) = 94.45 kg.
                    w("2026-01-02", 80),
                ],
            }),
        );
        expect(s.weight).toEqual({
            start_g: 97000,
            end_g: 94450,
            change_g: -2550,
        });
    });

    test("one in-year weigh-in day is null even with warm-up rows", () => {
        const s = computeWrapped(
            input({
                weights: [
                    { weight_g: 90000, logged_at: at("2025-12-01", "07:00") },
                    { weight_g: 85000, logged_at: at("2025-12-30", "07:00") },
                    { weight_g: 80000, logged_at: at("2026-02-01", "07:00") },
                ],
            }),
        );
        expect(s.weight).toBeNull();
    });

    test("fewer than two weigh-in days is null", () => {
        const s = computeWrapped(
            input({
                weights: [
                    { weight_g: 80000, logged_at: at("2026-02-01", "07:00") },
                    { weight_g: 81000, logged_at: at("2026-02-01", "21:00") },
                ],
            }),
        );
        expect(s.weight).toBeNull();
        expect(s.weight_unit).toBe("kg");
    });
});

describe("first meal", () => {
    test("the year's first meal, its description clipped to 80", () => {
        const s = computeWrapped(
            input({
                meals: [
                    meal("2026-01-03", "09:00", { description: "Second" }),
                    meal("2026-01-02", "21:00", {
                        description: "y".repeat(100),
                    }),
                ],
            }),
        );
        expect(s.first_meal!.date).toBe("2026-01-02");
        expect([...s.first_meal!.description]).toHaveLength(80);
    });

    test("alcohol-bearing meals are skipped unless alcohol tracking is on", () => {
        const meals = [
            meal("2026-01-01", "00:30", {
                description: "Champagne",
                alcohol_g: 12,
            }),
            meal("2026-01-01", "11:00", { description: "Pancakes" }),
        ];
        const off = computeWrapped(input({ meals }));
        expect(off.first_meal).toEqual({
            date: "2026-01-01",
            description: "Pancakes",
        });
        const on = computeWrapped(
            input({
                meals,
                profile: profile({ alcohol_tracking_enabled: true }),
            }),
        );
        expect(on.first_meal?.description).toBe("Champagne");
        const onlyAlcohol = computeWrapped(input({ meals: [meals[0]!] }));
        expect(onlyAlcohol.first_meal).toBeNull();
        expect(onlyAlcohol.meals).toBe(1);
    });
});

describe("localStamper", () => {
    test("equals dateInTz, formatLocalDateTime and dowInTz", () => {
        const zones = [
            "UTC",
            "Europe/Kyiv",
            "America/Los_Angeles",
            "Asia/Kolkata",
            "Australia/Lord_Howe",
            "Pacific/Chatham",
        ];
        for (const tz of zones) {
            const s = localStamper(tz);
            // Every 23h 13m 17s across two years: each step lands 46m 43s
            // earlier in the local day, so ~750 samples per zone still sweep
            // every hour, minute band and DST edge region. (The reference
            // helpers build a formatter per call, so a denser walk ran past
            // bun's 5 s default on a slow CI box.)
            for (
                let t = Date.UTC(2025, 0, 1);
                t < Date.UTC(2027, 0, 1);
                t += 83_597_000
            ) {
                const iso = new Date(t).toISOString();
                const got = s(iso);
                expect([tz, iso, got]).toEqual([
                    tz,
                    iso,
                    {
                        date: dateInTz(iso, tz),
                        clock: formatLocalDateTime(iso, tz).slice(11, 19),
                        dow: dowInTz(iso, tz),
                    },
                ]);
            }
        }
    }, 30_000);
});

describe("cost", () => {
    test("a heavy year (3,000 meals, 50 goal rows) computes in well under 300 ms", () => {
        // Measured 12-26 ms after the one-formatter rewrite (340-750 ms
        // before); the bound is generous so a slow CI box does not flake.
        const meals: Meal[] = [];
        const t0 = Date.UTC(2025, 0, 1);
        for (let i = 0; i < 3000; i++)
            meals.push({
                ...meal("2025-01-01", "08:00", {
                    description: `Food ${i % 40}`,
                    calories: 400 + (i % 13) * 37.3,
                }),
                logged_at: new Date(
                    t0 + Math.floor((i / 3000) * 365 * 86_400_000),
                ).toISOString(),
            });
        const history = Array.from({ length: 50 }, (_, i) =>
            goals(
                new Date(t0 + (i * 7 - 30) * 86_400_000).toISOString(),
                1800 + (i % 5) * 100,
            ),
        );
        const heavy = input({ year: 2025, meals, history });
        computeWrapped(heavy); // warm-up
        const start = performance.now();
        const s = computeWrapped(heavy);
        const ms = performance.now() - start;
        expect(s.meals).toBe(3000);
        expect(ms).toBeLessThan(300);
    });
});
