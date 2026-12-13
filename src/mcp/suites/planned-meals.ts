import { describe, expect, test } from "bun:test";
import { addedSugarMissingText } from "../../added-sugar.js";
import { shiftLocalDate, todayInTz } from "../../tz.js";
import {
    MAX_PLANNED_MEALS_PER_USER,
    MEALS_RANGE_MAX_DAYS,
    PLAN_AHEAD_MAX_DAYS,
} from "../constants.js";
import {
    MEAL_ID,
    PLANNED_ID,
    SAVED_ID,
    db,
    goals,
    ingredient,
    plannedMealRow,
    savedMealId,
    savedMealRow,
    storedMeal,
    textOf,
    withAddedSugarGate,
    withTools,
} from "../test-harness.js";

// The harness profile is in UTC, so a local wall clock is the UTC instant.
function setup() {
    const today = todayInTz("UTC");
    return {
        today,
        yesterday: shiftLocalDate(today, -1),
        tomorrow: shiftLocalDate(today, 1),
        dayAfter: shiftLocalDate(today, 2),
    };
}

export function registerPlannedMealSuites(): void {
    describe("plan_meal", () => {
        test("plans a saved meal scaled by servings, and logs nothing", async () => {
            const { tomorrow } = setup();
            db.savedMeals = [
                savedMealRow({
                    calories: 200,
                    items: [
                        ingredient(1, "Oats", { amount: 50, unit: "g" }),
                        ingredient(2, "Banana"),
                    ],
                }),
            ];
            await withTools(null, async (call) => {
                const r = await call("plan_meal", {
                    saved_meal: "Oatmeal bowl",
                    servings: 2,
                    planned_for: `${tomorrow}T08:00`,
                });
                expect(r.isError).toBeFalsy();
                expect(db.plannedMeals).toHaveLength(1);
                const planned = db.plannedMeals[0]!;
                expect(planned.planned_for).toBe(`${tomorrow}T08:00:00.000Z`);
                expect(planned.meal_type).toBe("breakfast");
                expect(planned.description).toBe(
                    "Oatmeal with banana (2 servings)",
                );
                expect(planned.calories).toBe(400);
                expect(planned.saved_meal_id).toBe(SAVED_ID);
                expect(planned.items.map((i) => i.amount)).toEqual([100, null]);
                expect(db.inserted).toHaveLength(0);
                expect(textOf(r)).toContain(`[planned meal id: ${planned.id}]`);
                expect(textOf(r)).toContain(
                    "until confirm_planned_meal logs it as eaten",
                );
            });
        });

        test("plans a described meal from its totals", async () => {
            const { tomorrow } = setup();
            await withTools(null, async (call) => {
                const r = await call("plan_meal", {
                    description: "Salmon and potatoes",
                    meal_type: "dinner",
                    calories: 700,
                    protein_g: 40,
                    sugar_g: 3,
                    added_sugar_g: 0,
                    planned_for: tomorrow,
                });
                expect(r.isError).toBeFalsy();
                const planned = db.plannedMeals[0]!;
                expect(planned.calories).toBe(700);
                expect(planned.protein_g).toBe(40);
                expect(planned.fat_g).toBeNull();
                expect(planned.saved_meal_id).toBeNull();
                // A bare date anchors at local noon, as logged_at does.
                expect(planned.planned_for).toBe(`${tomorrow}T12:00:00.000Z`);
                expect(planned.nutrient_sources?.calories?.s).toBe("estimate");
            });
        });

        test("refuses values beside a saved meal, and its adjustments without one", async () => {
            const { tomorrow } = setup();
            db.savedMeals = [savedMealRow()];
            await withTools(null, async (call) => {
                const withTotals = await call("plan_meal", {
                    saved_meal: "Oatmeal bowl",
                    calories: 500,
                    planned_for: tomorrow,
                });
                expect(withTotals.isError).toBe(true);
                expect(textOf(withTotals)).toContain(
                    "A saved meal brings its own values",
                );
                const servingsAlone = await call("plan_meal", {
                    description: "Toast",
                    meal_type: "breakfast",
                    servings: 2,
                    planned_for: tomorrow,
                });
                expect(servingsAlone.isError).toBe(true);
                expect(textOf(servingsAlone)).toContain(
                    "they come with saved_meal",
                );
                const undescribed = await call("plan_meal", {
                    calories: 300,
                    planned_for: tomorrow,
                });
                expect(undescribed.isError).toBe(true);
                expect(textOf(undescribed)).toContain(
                    "description and meal_type",
                );
                expect(db.plannedMeals).toHaveLength(0);
            });
        });

        test("plans from today to the planning horizon, and nothing outside it", async () => {
            const { today, yesterday } = setup();
            const last = shiftLocalDate(today, PLAN_AHEAD_MAX_DAYS);
            const meal = {
                description: "Soup",
                meal_type: "lunch",
                calories: 250,
            };
            await withTools(null, async (call) => {
                for (const date of [yesterday, shiftLocalDate(last, 1)]) {
                    const r = await call("plan_meal", {
                        ...meal,
                        planned_for: date,
                    });
                    expect(r.isError, date).toBe(true);
                    expect(textOf(r)).toContain(
                        `a meal can be planned from today (${today}) to ${last}`,
                    );
                }
                const garbled = await call("plan_meal", {
                    ...meal,
                    planned_for: "next tuesday",
                });
                expect(garbled.isError).toBe(true);
                expect(textOf(garbled)).toContain("planned_for is invalid");
                expect(db.plannedMeals).toHaveLength(0);

                for (const date of [`${today}T07:00`, last]) {
                    const r = await call("plan_meal", {
                        ...meal,
                        planned_for: date,
                    });
                    expect(r.isError, date).toBeFalsy();
                }
                expect(db.plannedMeals).toHaveLength(2);
            });
        });

        test("checks a described meal's sugar the way log_meal does", async () => {
            const { tomorrow } = setup();
            const meal = {
                description: "Lemonade",
                meal_type: "snack",
                calories: 120,
                planned_for: tomorrow,
            };
            await withAddedSugarGate(true, async () => {
                await withTools(null, async (call) => {
                    const missing = await call("plan_meal", {
                        ...meal,
                        sugar_g: 30,
                    });
                    expect(missing.isError).toBe(true);
                    expect(textOf(missing)).toContain(addedSugarMissingText());
                    const over = await call("plan_meal", {
                        ...meal,
                        sugar_g: 10,
                        added_sugar_g: 30,
                    });
                    expect(over.isError).toBe(true);
                    expect(textOf(over)).toContain("is more than sugar_g");
                    expect(db.plannedMeals).toHaveLength(0);
                });
            });
        });

        test("refuses a plan past the per-account cap", async () => {
            const { tomorrow } = setup();
            db.plannedMeals = Array.from(
                { length: MAX_PLANNED_MEALS_PER_USER },
                (_, i) => plannedMealRow({ id: savedMealId(0xd00 + i) }),
            );
            await withTools(null, async (call) => {
                const r = await call("plan_meal", {
                    description: "Soup",
                    meal_type: "lunch",
                    calories: 250,
                    planned_for: tomorrow,
                });
                expect(r.isError).toBe(true);
                expect(textOf(r)).toContain(
                    `already holds ${MAX_PLANNED_MEALS_PER_USER} planned meals`,
                );
                expect(db.plannedMeals).toHaveLength(
                    MAX_PLANNED_MEALS_PER_USER,
                );
            });
        });

        test("the cap's refusal says how many plans lie before today and which dates they span", async () => {
            const { today, tomorrow } = setup();
            const earliest = shiftLocalDate(today, -40);
            const latest = shiftLocalDate(earliest, 2);
            db.plannedMeals = Array.from(
                { length: MAX_PLANNED_MEALS_PER_USER },
                (_, i) =>
                    plannedMealRow({
                        id: savedMealId(0xd00 + i),
                        planned_for:
                            i < 3
                                ? `${shiftLocalDate(earliest, i)}T12:00:00.000Z`
                                : `${tomorrow}T12:00:00.000Z`,
                    }),
            );
            const meal = {
                description: "Soup",
                meal_type: "lunch",
                calories: 250,
                planned_for: tomorrow,
            };
            const expected = `3 of them are dated before today (${today}), from ${earliest} to ${latest}; get_meal_plan lists them by start_date and end_date, at most ${MEALS_RANGE_MAX_DAYS} days per call.`;
            await withTools(null, async (call) => {
                const r = await call("plan_meal", meal);
                expect(r.isError).toBe(true);
                expect(textOf(r)).toContain(expected);
                // The rpc's refusal carries the same detail.
                db.plannedCountSeen = MAX_PLANNED_MEALS_PER_USER - 1;
                const raced = await call("plan_meal", meal);
                expect(raced.isError).toBe(true);
                expect(textOf(raced)).toContain(expected);
            });
            // A single past plan is named by its own date.
            db.plannedCountSeen = null;
            db.plannedMeals = db.plannedMeals.map((p, i) => ({
                ...p,
                planned_for:
                    i === 0
                        ? `${earliest}T12:00:00.000Z`
                        : `${tomorrow}T12:00:00.000Z`,
            }));
            await withTools(null, async (call) => {
                const r = await call("plan_meal", meal);
                expect(r.isError).toBe(true);
                expect(textOf(r)).toContain(
                    `1 of them is dated before today (${today}), on ${earliest}; get_meal_plan lists it with start_date set to that date.`,
                );
            });
            // With every plan from today on, there is nothing earlier to name.
            db.plannedMeals = db.plannedMeals.map((p) => ({
                ...p,
                planned_for: `${tomorrow}T12:00:00.000Z`,
            }));
            await withTools(null, async (call) => {
                const r = await call("plan_meal", meal);
                expect(r.isError).toBe(true);
                expect(textOf(r)).toContain(
                    `already holds ${MAX_PLANNED_MEALS_PER_USER} planned meals`,
                );
                expect(textOf(r)).not.toContain("before today");
            });
        });

        test("refuses at the cap when a concurrent plan filled the last slot after the count", async () => {
            const { tomorrow } = setup();
            db.plannedMeals = Array.from(
                { length: MAX_PLANNED_MEALS_PER_USER },
                (_, i) => plannedMealRow({ id: savedMealId(0xd00 + i) }),
            );
            // The tool's count ran while one slot was still free; the rpc's
            // locked count is the one that holds.
            db.plannedCountSeen = MAX_PLANNED_MEALS_PER_USER - 1;
            await withTools(null, async (call) => {
                const r = await call("plan_meal", {
                    description: "Soup",
                    meal_type: "lunch",
                    calories: 250,
                    planned_for: tomorrow,
                });
                expect(r.isError).toBe(true);
                expect(textOf(r)).toContain(
                    `already holds ${MAX_PLANNED_MEALS_PER_USER} planned meals`,
                );
                expect(db.plannedMeals).toHaveLength(
                    MAX_PLANNED_MEALS_PER_USER,
                );
            });
        });
    });

    describe("get_meal_plan", () => {
        test("multi-day plans retain the default alongside per-date projections", async () => {
            db.goals = goals({
                weekday_goals: { "6": { daily_calories: 2500 } },
            });
            db.plannedMeals = ["2030-01-05", "2030-01-06"].map((date, index) =>
                plannedMealRow({
                    id: savedMealId(0xe01 + index),
                    planned_for: date + "T12:00:00Z",
                    calories: 700,
                }),
            );
            await withTools(null, async (call) => {
                const result = await call("get_meal_plan", {
                    start_date: "2030-01-05",
                    end_date: "2030-01-06",
                });
                expect(result.structuredContent?.calorie_goal).toBe(2000);
                expect(
                    result._meta?.["nutrition-mcp.com/calorie-targets"],
                ).toEqual({
                    v: 1,
                    days: { "2030-01-05": 2500, "2030-01-06": 2000 },
                });
                expect(textOf(result)).toContain("700 / 2500 kcal");
                expect(textOf(result)).toContain("700 / 2000 kcal");
            });
        });
        test("lists each day's plan and projects it onto the meals already logged", async () => {
            const { tomorrow, dayAfter } = setup();
            db.goals = goals();
            db.plannedMeals = [
                plannedMealRow({
                    id: savedMealId(0xe01),
                    planned_for: `${tomorrow}T19:00:00.000Z`,
                    meal_type: "dinner",
                    description: "Salmon and potatoes",
                    calories: 700,
                }),
                plannedMealRow({
                    id: savedMealId(0xe02),
                    planned_for: `${tomorrow}T12:30:00.000Z`,
                }),
                plannedMealRow({
                    id: savedMealId(0xe03),
                    planned_for: `${dayAfter}T12:30:00.000Z`,
                }),
            ];
            db.meals = [
                storedMeal({
                    logged_at: `${tomorrow}T08:00:00.000Z`,
                    description: "Porridge",
                    meal_type: "breakfast",
                    calories: 300,
                }),
            ];
            await withTools(null, async (call) => {
                const r = await call("get_meal_plan", {
                    start_date: tomorrow,
                    end_date: dayAfter,
                });
                expect(r.isError).toBeFalsy();
                const text = textOf(r);
                expect(text).toContain("3 planned meals");
                expect(text).toContain(
                    `## ${tomorrow} (2 planned, 1 meal already logged)`,
                );
                expect(text).toContain(
                    `## ${dayAfter} (1 planned, nothing logged yet)`,
                );
                // Ordered by time, each with the id the plan tools take.
                expect(text.indexOf(savedMealId(0xe02))).toBeLessThan(
                    text.indexOf(savedMealId(0xe01)),
                );
                expect(text).toContain(
                    `[planned meal id: ${savedMealId(0xe01)}]`,
                );
                // 300 logged + 600 + 700 planned; the next day is the plan alone.
                expect(text).toContain("Calories: 1600 / 2000 kcal");
                expect(text).toContain("Calories: 600 / 2000 kcal");
                expect(text).not.toContain("Water");
                // The widget's payload: the same days, as numbers.
                expect(r.structuredContent).toEqual({
                    locale: "en",
                    start_date: tomorrow,
                    end_date: dayAfter,
                    today: todayInTz("UTC"),
                    calorie_goal: 2000,
                    days: [
                        {
                            date: tomorrow,
                            logged: [
                                {
                                    time: "08:00",
                                    meal_type: "breakfast",
                                    description: "Porridge",
                                    calories: 300,
                                },
                            ],
                            planned: [
                                {
                                    id: savedMealId(0xe02),
                                    time: "12:30",
                                    meal_type: "lunch",
                                    description: "Chicken and rice",
                                    calories: 600,
                                },
                                {
                                    id: savedMealId(0xe01),
                                    time: "19:00",
                                    meal_type: "dinner",
                                    description: "Salmon and potatoes",
                                    calories: 700,
                                },
                            ],
                            logged_calories: 300,
                            projected_calories: 1600,
                            over: [],
                        },
                        {
                            date: dayAfter,
                            logged: [],
                            planned: [
                                {
                                    id: savedMealId(0xe03),
                                    time: "12:30",
                                    meal_type: "lunch",
                                    description: "Chicken and rice",
                                    calories: 600,
                                },
                            ],
                            logged_calories: 0,
                            projected_calories: 600,
                            over: [],
                        },
                    ],
                });
            });
        });

        test("hands the widget the limits a projected day goes over, not the floors it passes", async () => {
            const { tomorrow } = setup();
            db.goals = goals();
            db.plannedMeals = [
                plannedMealRow({
                    planned_for: `${tomorrow}T19:00:00.000Z`,
                    calories: 2300,
                    // Protein and fiber are floors: passing them is not over.
                    protein_g: 200,
                    fiber_g: 45,
                    fat_g: 90,
                    sugar_g: 50,
                    added_sugar_g: 10,
                    // Under the 400 mg limit.
                    caffeine_mg: 120,
                    // Past the 28 g limit, but alcohol tracking is off.
                    alcohol_g: 40,
                }),
            ];
            await withTools(null, async (call) => {
                const r = await call("get_meal_plan", { start_date: tomorrow });
                const sc = r.structuredContent as {
                    days: Array<{ projected_calories: number; over: unknown }>;
                };
                expect(sc.days[0]?.projected_calories).toBe(2300);
                expect(sc.days[0]?.over).toEqual([
                    { nutrient: "fat_g", value: 90, goal: 70 },
                    { nutrient: "sugar_g", value: 50, goal: 40 },
                ]);
            });
            await withTools("us", async (call) => {
                const r = await call("get_meal_plan", { start_date: tomorrow });
                const sc = r.structuredContent as {
                    days: Array<{ over: Array<{ nutrient: string }> }>;
                };
                expect(sc.days[0]?.over.map((o) => o.nutrient)).toEqual([
                    "fat_g",
                    "sugar_g",
                    "alcohol_g",
                ]);
            });
        });

        test("covers today and the next six days by default", async () => {
            const { today } = setup();
            await withTools(null, async (call) => {
                const r = await call("get_meal_plan", {});
                expect(textOf(r)).toBe(
                    `No meals planned between ${today} and ${shiftLocalDate(today, 6)}.`,
                );
                expect(db.plannedRangeArgs).toEqual([
                    [today, shiftLocalDate(today, 6)],
                ]);
                // The widget still gets the range, to say nothing is planned.
                expect(r.structuredContent).toEqual({
                    locale: "en",
                    start_date: today,
                    end_date: shiftLocalDate(today, 6),
                    today,
                    calorie_goal: null,
                    days: [],
                });
            });
        });

        test("shows totals alone without goals, and refuses a range past a month", async () => {
            const { tomorrow } = setup();
            db.plannedMeals = [
                plannedMealRow({ planned_for: `${tomorrow}T12:30:00.000Z` }),
            ];
            await withTools(null, async (call) => {
                const r = await call("get_meal_plan", { start_date: tomorrow });
                expect(textOf(r)).toContain("No nutrition goals are set");
                expect(textOf(r)).toContain("Calories: 600 kcal");
                const long = await call("get_meal_plan", {
                    start_date: tomorrow,
                    end_date: shiftLocalDate(tomorrow, 31),
                });
                expect(long.isError).toBe(true);
                expect(textOf(long)).toContain("Date range too long");
            });
        });
    });

    describe("confirm_planned_meal", () => {
        test("logs a plan whose time has passed at that time, with its values and items", async () => {
            const plannedFor = new Date(
                Date.now() - 2 * 3600_000,
            ).toISOString();
            db.plannedMeals = [
                plannedMealRow({
                    planned_for: plannedFor,
                    saved_meal_id: SAVED_ID,
                    items: [ingredient(1, "Chicken"), ingredient(2, "Rice")],
                }),
            ];
            await withTools(null, async (call) => {
                const r = await call("confirm_planned_meal", {
                    id: PLANNED_ID,
                });
                expect(r.isError).toBeFalsy();
                const input = db.confirmed[0]!;
                expect(input.logged_at).toBe(plannedFor);
                expect(input.description).toBe("Chicken and rice");
                expect(input.meal_type).toBe("lunch");
                expect(input.calories).toBe(600);
                expect(input.saved_meal_id).toBe(SAVED_ID);
                expect(
                    (input.items as { name: string }[]).map((i) => i.name),
                ).toEqual(["Chicken", "Rice"]);
                expect(db.plannedMeals).toHaveLength(0);
                expect(textOf(r)).toContain("Planned meal logged as eaten");
                expect(r.structuredContent?.action).toBe("logged");
            });
        });

        test("logs a plan still ahead now, and an explicit logged_at as given", async () => {
            const { tomorrow, yesterday } = setup();
            db.plannedMeals = [
                plannedMealRow({ planned_for: `${tomorrow}T12:30:00.000Z` }),
                plannedMealRow({
                    id: savedMealId(0xe04),
                    planned_for: `${tomorrow}T19:00:00.000Z`,
                }),
            ];
            await withTools(null, async (call) => {
                await call("confirm_planned_meal", { id: PLANNED_ID });
                expect(db.confirmed[0]!.logged_at).toBeUndefined();
                await call("confirm_planned_meal", {
                    id: savedMealId(0xe04),
                    logged_at: `${yesterday}T19:00`,
                });
                expect(db.confirmed[1]!.logged_at).toBe(
                    `${yesterday}T19:00:00.000Z`,
                );
            });
        });

        test("a plan already confirmed is not logged twice", async () => {
            db.plannedMeals = [plannedMealRow()];
            await withTools(null, async (call) => {
                const first = await call("confirm_planned_meal", {
                    id: PLANNED_ID,
                });
                expect(first.isError).toBeFalsy();
                const second = await call("confirm_planned_meal", {
                    id: PLANNED_ID,
                });
                expect(second.isError).toBe(true);
                expect(textOf(second)).toContain(
                    `No planned meal found with id ${PLANNED_ID}`,
                );
                expect(db.confirmed).toHaveLength(1);
                const garbled = await call("confirm_planned_meal", {
                    id: "lunch",
                });
                expect(garbled.isError).toBe(true);
                expect(textOf(garbled)).toContain("get_meal_plan");
            });
        });

        test("two identical plans for the same date are both logged", async () => {
            const { today, yesterday } = setup();
            const secondId = savedMealId(0xe05);
            await withTools(null, async (call) => {
                for (let i = 0; i < 2; i++) {
                    const r = await call("plan_meal", {
                        description: "Chicken and rice",
                        meal_type: "lunch",
                        calories: 600,
                        planned_for: today,
                    });
                    expect(r.isError).toBeFalsy();
                }
                expect(db.plannedMeals).toHaveLength(2);
                const [a, b] = db.plannedMeals;
                expect(a!.planned_for).toBe(b!.planned_for);
                // Distinct ids, as the database would assign them, and both
                // plans' shared noon already past, so each is logged at it.
                const past = `${yesterday}T12:00:00.000Z`;
                db.plannedMeals = [
                    { ...a!, planned_for: past },
                    { ...b!, id: secondId, planned_for: past },
                ];
                for (const id of [a!.id, secondId]) {
                    const r = await call("confirm_planned_meal", { id });
                    expect(r.isError).toBeFalsy();
                    expect(textOf(r)).toContain("Planned meal logged as eaten");
                }
                expect(db.confirmed).toHaveLength(2);
                expect(db.confirmed[0]!.logged_at).toBe(past);
                expect(db.confirmed[1]!.logged_at).toBe(past);
                expect(db.plannedMeals).toHaveLength(0);
            });
        });

        test("says so when the plan matched a meal already logged", async () => {
            db.plannedMeals = [plannedMealRow()];
            db.dedupe = true;
            await withTools(null, async (call) => {
                const r = await call("confirm_planned_meal", {
                    id: PLANNED_ID,
                });
                expect(r.isError).toBeFalsy();
                expect(textOf(r)).toContain(
                    "matched a meal already logged, so nothing new was added",
                );
                expect(db.plannedMeals).toHaveLength(0);
            });
        });
    });

    describe("update_planned_meal", () => {
        test("moves a plan and changes its type, and refuses an empty change", async () => {
            const { tomorrow, yesterday } = setup();
            db.plannedMeals = [plannedMealRow()];
            await withTools(null, async (call) => {
                const r = await call("update_planned_meal", {
                    id: PLANNED_ID,
                    planned_for: `${tomorrow}T19:00`,
                    meal_type: "dinner",
                });
                expect(r.isError).toBeFalsy();
                expect(db.plannedMeals[0]!.planned_for).toBe(
                    `${tomorrow}T19:00:00.000Z`,
                );
                expect(db.plannedMeals[0]!.meal_type).toBe("dinner");
                expect(db.plannedMeals[0]!.calories).toBe(600);
                expect(textOf(r)).toContain("Planned meal updated");

                const empty = await call("update_planned_meal", {
                    id: PLANNED_ID,
                });
                expect(empty.isError).toBe(true);
                expect(textOf(empty)).toContain("Nothing to change");

                const past = await call("update_planned_meal", {
                    id: PLANNED_ID,
                    planned_for: yesterday,
                });
                expect(past.isError).toBe(true);
                expect(db.plannedMeals[0]!.meal_type).toBe("dinner");

                const gone = await call("update_planned_meal", {
                    id: MEAL_ID,
                    notes: "with lemon",
                });
                expect(gone.isError).toBe(true);
                expect(textOf(gone)).toContain("No planned meal found");
            });
        });
    });

    describe("delete_planned_meal", () => {
        test("removes the plan once, and leaves logged meals alone", async () => {
            db.plannedMeals = [plannedMealRow()];
            db.meals = [storedMeal({ calories: 300 })];
            await withTools(null, async (call) => {
                const r = await call("delete_planned_meal", { id: PLANNED_ID });
                expect(textOf(r)).toBe(`Planned meal ${PLANNED_ID} deleted.`);
                expect(db.plannedMeals).toHaveLength(0);
                expect(db.meals).toHaveLength(1);
                const again = await call("delete_planned_meal", {
                    id: PLANNED_ID,
                });
                expect(textOf(again)).toBe(
                    `No planned meal found with id ${PLANNED_ID}.`,
                );
            });
        });
    });
}
