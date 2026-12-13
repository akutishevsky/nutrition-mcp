import { z } from "zod";
import { withAnalytics } from "../../analytics.js";
import { ToolError } from "../../errors.js";
import {
    MEAL_LISTING_MAX_CHARS,
    formatMealCompact,
    formatMealFull,
    type AlcoholDisplay,
} from "../../meal-listing.js";
import { MEAL_TYPES, isMealType } from "../../meal-types.js";
import {
    confirmPlannedMeal,
    countPlannedMeals,
    createPlannedMeal,
    deletePlannedMeal,
    getMealsInRange,
    getNutritionGoals,
    getPlannedMeal,
    getUserLocale,
    getPlannedMealsInRange,
    getUserTimezone,
    isUuid,
    PlannedMealLimitError,
    summarizePlannedMealsBefore,
    updatePlannedMeal,
    type Meal,
    type NutritionGoals,
    type PlannedMeal,
    type PlannedMealInput,
    type PlannedMealWithItems,
} from "../../supabase.js";
import {
    dateInTz,
    formatLocalDateTime,
    shiftLocalDate,
    todayInTz,
    zonedDayStartUtc,
} from "../../tz.js";
import {
    MAX_ALCOHOL_G,
    MAX_CAFFEINE_MG,
    MAX_CALORIES,
    MAX_MACRO_G,
    MAX_PLANNED_MEALS_PER_USER,
    MAX_SODIUM_MG,
    MEALS_RANGE_MAX_DAYS,
    MEAL_LOGGED_WIDGET_URI,
    MEAL_PLAN_DEFAULT_DAYS,
    MEAL_PLAN_WIDGET_URI,
    PLAN_AHEAD_MAX_DAYS,
    PLANNED_MEAL_ID_SOURCES,
} from "../constants.js";
import type { ToolContext } from "../context.js";
import {
    alcoholHiddenNote,
    formatProgress,
    hasActiveTarget,
    notUuidText,
} from "../formatters.js";
import {
    assertDateRange,
    buildMealProgress,
    describedMealValues,
    missingNutrientNoteFor,
    nutrientsFrom,
    resolvePlannedFor,
    resolveWriteTimestamp,
    savedMealEntryValues,
    totalsAsInput,
} from "../helpers.js";
import {
    blankAsAbsent,
    FOOD_REF_DESCRIPTION,
    FOOD_REF_INPUT,
    ITEM_AMOUNTS_INPUT,
    LEAVE_OUT_INPUT,
    LOGGED_AT_FORMS_PLAIN,
    LOG_MEAL_ITEMS_DESCRIPTION,
    MEAL_ITEM_INPUT,
    MEAL_PLAN_OUTPUT_SCHEMA,
    MEAL_PROGRESS_OUTPUT_SCHEMA,
    SERVINGS_INPUT,
    USER_STATED_INPUT,
} from "../schemas.js";
import {
    scheduledBudget,
    calorieMetaEntry,
    nutrientPresence,
    sumMeals,
    type DailyTotals,
} from "../totals.js";

const MEAL_TYPE_DESCRIPTION =
    "The meal's place in the user's own day, as the user names it: breakfast, second_breakfast (a mid-morning meal), lunch, afternoon_snack, dinner (the main evening meal), supper (a later, lighter meal after dinner, including late-night eating), pre_workout, post_workout, or snack. The same clock time is a different meal in different cultures.";

const PLANNED_FOR_DESCRIPTION = `When the meal is planned for, from today to ${PLAN_AHEAD_MAX_DAYS} days ahead. ${LOGGED_AT_FORMS_PLAIN}`;

const NOT_COUNTED =
    "A planned meal is in no total, goal, trend or meal listing until confirm_planned_meal logs it as eaten.";

/** plan_meal's refusal at the cap, from its own count or from the rpc's
 *  (insert_planned_meal counts under a per-user lock, so concurrent calls
 *  that both passed the first count still stop at the cap). Plans from past
 *  days still count, and get_meal_plan starts at today, so the refusal says
 *  how many lie before today and from which date they show up. */
async function planLimitError(userId: string): Promise<ToolError> {
    const tz = await getUserTimezone(userId);
    const today = todayInTz(tz);
    const past = await summarizePlannedMealsBefore(
        userId,
        zonedDayStartUtc(today, tz).toISOString(),
    );
    let where = "";
    if (past.count > 0 && past.earliest && past.latest) {
        const first = dateInTz(past.earliest, tz);
        const last = dateInTz(past.latest, tz);
        where =
            first === last
                ? ` ${past.count} of them ${past.count === 1 ? "is" : "are"} dated before today (${today}), on ${first}; get_meal_plan lists ${past.count === 1 ? "it" : "them"} with start_date set to that date.`
                : ` ${past.count} of them are dated before today (${today}), from ${first} to ${last}; get_meal_plan lists them by start_date and end_date, at most ${MEALS_RANGE_MAX_DAYS} days per call.`;
    }
    return new ToolError(
        `This account already holds ${MAX_PLANNED_MEALS_PER_USER} planned meals, the most it can keep.${where} delete_planned_meal removes one, and confirm_planned_meal turns one into a logged meal.`,
        { category: "meal_items_invalid" },
    );
}

/** The totals and readers that take meals take a planned meal as the meal it
 *  would be if eaten at its planned time. */
function asMeal(planned: PlannedMeal): Meal {
    return {
        ...planned,
        logged_at: planned.planned_for,
        idempotency_key: null,
    };
}

type MealPlanPayload = z.infer<typeof MEAL_PLAN_OUTPUT_SCHEMA>;
type MealPlanDay = MealPlanPayload["days"][number];

/** The goals besides calories a projected day can go over, in the order the
 *  text's projection lists them. Protein and fiber are floors, so passing
 *  them is not "over"; water is never planned. Carbs and fat are targets
 *  ("floor" in hasActiveTarget's terms: 0 means unset), over when passed. Alcohol counts only for a user
 *  who tracks it, as everywhere else. */
const PLAN_OVER_GOALS: ReadonlyArray<
    [keyof DailyTotals, keyof NutritionGoals, "floor" | "ceiling"]
> = [
    ["carbs_g", "daily_carbs_g", "floor"],
    ["fat_g", "daily_fat_g", "floor"],
    ["saturated_fat_g", "daily_saturated_fat_g", "ceiling"],
    ["sugar_g", "daily_sugar_g", "ceiling"],
    ["added_sugar_g", "daily_added_sugar_g", "ceiling"],
    ["alcohol_g", "daily_alcohol_g", "ceiling"],
    ["caffeine_mg", "daily_caffeine_mg", "ceiling"],
    ["sodium_mg", "daily_sodium_mg", "ceiling"],
];

const round1 = (v: number) => Math.round(v * 10) / 10;

/** "HH:MM" of an instant on the user's local clock. */
function localClock(instant: string, tz: string): string {
    return formatLocalDateTime(instant, tz).slice(11, 16);
}

/** One day of the widget's payload: the same meals, projection and goals
 *  planDay prints, as numbers. */
function planDayPayload(
    date: string,
    planned: PlannedMealWithItems[],
    logged: Meal[],
    goals: NutritionGoals | null,
    alcohol: AlcoholDisplay,
    tz: string,
): MealPlanDay {
    const all = [...logged, ...planned.map(asMeal)];
    const totals = sumMeals(all);
    const present = nutrientPresence(all);
    const over: MealPlanDay["over"] = [];
    for (const [key, goalKey, direction] of PLAN_OVER_GOALS) {
        if (key === "alcohol_g" && !alcohol) continue;
        const goal = goals?.[goalKey];
        if (typeof goal !== "number" || !hasActiveTarget(goal, direction))
            continue;
        if (key in present && !present[key as keyof typeof present]) continue;
        const value = round1(totals[key]);
        if (value > goal) over.push({ nutrient: key, value, goal });
    }
    const loggedCalories = sumMeals(logged).calories;
    return {
        date,
        logged: [...logged]
            .sort((a, b) => Date.parse(a.logged_at) - Date.parse(b.logged_at))
            .map((m) => ({
                time: localClock(m.logged_at, tz),
                meal_type: m.meal_type,
                description: m.description,
                calories: Math.round(m.calories ?? 0),
            })),
        planned: planned.map((p) => ({
            id: p.id,
            time: localClock(p.planned_for, tz),
            meal_type: p.meal_type,
            description: p.description,
            calories: Math.round(p.calories ?? 0),
        })),
        logged_calories: Math.round(loggedCalories),
        projected_calories: Math.round(totals.calories),
        over,
    };
}

function byPlannedTime(a: PlannedMeal, b: PlannedMeal): number {
    const time = Date.parse(a.planned_for) - Date.parse(b.planned_for);
    if (time !== 0) return time;
    // Bare-date plans all sit at local noon, so the day order of their types
    // is the only order they have.
    return MEAL_TYPES.indexOf(a.meal_type) - MEAL_TYPES.indexOf(b.meal_type);
}

function planDay(
    date: string,
    planned: PlannedMealWithItems[],
    logged: Meal[],
    goals: NutritionGoals | null,
    alcohol: AlcoholDisplay,
    tz: string,
): string {
    const lines = planned.map((p) =>
        formatMealCompact(
            asMeal(p),
            alcohol,
            tz,
            p.items.length,
            "planned meal id",
        ),
    );
    const all = [...logged, ...planned.map(asMeal)];
    const projection = formatProgress(
        sumMeals(all),
        goals,
        alcohol,
        nutrientPresence(all),
        false,
    );
    const loggedNote =
        logged.length > 0
            ? `${logged.length} meal${logged.length === 1 ? "" : "s"} already logged`
            : "nothing logged yet";
    return `## ${date} (${planned.length} planned, ${loggedNote})\n${lines.join("\n")}\nProjected day, logged and planned together:\n${projection}`;
}

export function registerPlannedMealsTools(ctx: ToolContext): void {
    const { server, userId, alcohol, analytics, uiMeta, withWidgetPrefs } = ctx;

    server.registerTool(
        "plan_meal",
        {
            title: "Plan Meal",
            description: `Put a meal on the calendar ahead of time, for a meal plan. ${NOT_COUNTED} A planned meal comes from a saved meal (saved_meal, by name or id, with servings, item_amounts and leave_out as log_saved_meal takes them), or is described like a log_meal entry: description, meal_type, and its totals or items. get_meal_plan lists planned meals by day with each day's projection against the goals.`,
            annotations: {
                title: "Plan Meal",
                readOnlyHint: false,
                destructiveHint: false,
                idempotentHint: false,
                openWorldHint: false,
            },
            inputSchema: z.object({
                planned_for: z.string().describe(PLANNED_FOR_DESCRIPTION),
                saved_meal: z
                    .string()
                    .min(1)
                    .max(200)
                    .optional()
                    .describe(
                        "The saved meal to plan, by name or by its id from get_saved_meals or search_meals. Its values are copied into the plan. Without it, description and meal_type describe the meal, with its totals or items.",
                    ),
                servings: SERVINGS_INPUT,
                item_amounts: ITEM_AMOUNTS_INPUT,
                leave_out: LEAVE_OUT_INPUT,
                description: z
                    .string()
                    .optional()
                    .describe(
                        "What is planned. Needed without saved_meal; with it, defaults to the saved meal's description.",
                    ),
                meal_type: z
                    .enum(MEAL_TYPES)
                    .optional()
                    .describe(
                        `${MEAL_TYPE_DESCRIPTION} Needed without saved_meal; with it, defaults to the saved meal's default type.`,
                    ),
                items: z
                    .array(MEAL_ITEM_INPUT)
                    .optional()
                    .describe(LOG_MEAL_ITEMS_DESCRIPTION),
                food_ref: FOOD_REF_INPUT.optional().describe(
                    `${FOOD_REF_DESCRIPTION} For a meal without items; with items, give food_ref on each item.`,
                ),
                user_stated: USER_STATED_INPUT,
                calories: blankAsAbsent(
                    z.coerce
                        .number()
                        .min(0)
                        .max(MAX_CALORIES)
                        .optional()
                        .describe("Total calories, as log_meal's calories."),
                ),
                protein_g: blankAsAbsent(
                    z.coerce
                        .number()
                        .min(0)
                        .max(MAX_MACRO_G)
                        .optional()
                        .describe("Protein in grams."),
                ),
                carbs_g: blankAsAbsent(
                    z.coerce
                        .number()
                        .min(0)
                        .max(MAX_MACRO_G)
                        .optional()
                        .describe("Carbohydrates in grams."),
                ),
                fat_g: blankAsAbsent(
                    z.coerce
                        .number()
                        .min(0)
                        .max(MAX_MACRO_G)
                        .optional()
                        .describe("Fat in grams."),
                ),
                saturated_fat_g: blankAsAbsent(
                    z.coerce
                        .number()
                        .min(0)
                        .max(MAX_MACRO_G)
                        .optional()
                        .describe(
                            "Saturated fat in grams, as log_meal's saturated_fat_g: part of fat_g, never more than it.",
                        ),
                ),
                trans_fat_g: blankAsAbsent(
                    z.coerce
                        .number()
                        .min(0)
                        .max(MAX_MACRO_G)
                        .optional()
                        .describe(
                            "Trans fat in grams, as log_meal's trans_fat_g.",
                        ),
                ),
                fiber_g: blankAsAbsent(
                    z.coerce
                        .number()
                        .min(0)
                        .max(MAX_MACRO_G)
                        .optional()
                        .describe("Fiber in grams, as log_meal's fiber_g."),
                ),
                sugar_g: blankAsAbsent(
                    z.coerce
                        .number()
                        .min(0)
                        .max(MAX_MACRO_G)
                        .optional()
                        .describe(
                            "Total sugars in grams, as log_meal's sugar_g.",
                        ),
                ),
                added_sugar_g: blankAsAbsent(
                    z.coerce
                        .number()
                        .min(0)
                        .max(MAX_MACRO_G)
                        .optional()
                        .describe(
                            "Added sugars in grams, as log_meal's added_sugar_g. Never more than sugar_g.",
                        ),
                ),
                alcohol_g: blankAsAbsent(
                    z.coerce
                        .number()
                        .min(0)
                        .max(MAX_ALCOHOL_G)
                        .optional()
                        .describe(
                            "Grams of pure ethanol, as log_meal's alcohol_g.",
                        ),
                ),
                caffeine_mg: blankAsAbsent(
                    z.coerce
                        .number()
                        .min(0)
                        .max(MAX_CAFFEINE_MG)
                        .optional()
                        .describe(
                            "Caffeine in milligrams, as log_meal's caffeine_mg.",
                        ),
                ),
                sodium_mg: blankAsAbsent(
                    z.coerce
                        .number()
                        .min(0)
                        .max(MAX_SODIUM_MG)
                        .optional()
                        .describe(
                            "Sodium in milligrams (sodium, not salt), as log_meal's sodium_mg.",
                        ),
                ),
                notes: z.string().optional().describe("Additional notes"),
            }),
        },
        async ({
            planned_for: plannedFor,
            saved_meal: savedMeal,
            servings,
            item_amounts: itemAmounts,
            leave_out: leaveOut,
            description,
            meal_type: mealType,
            items: rawItems,
            food_ref: foodRef,
            user_stated: userStated,
            notes,
            ...totals
        }) => {
            return withAnalytics(
                "plan_meal",
                async () => {
                    let input: Omit<PlannedMealInput, "planned_for">;
                    let items: PlannedMealWithItems["items"];
                    if (savedMeal !== undefined) {
                        if (
                            rawItems !== undefined ||
                            Object.values(totals).some(
                                (v) => v !== undefined,
                            ) ||
                            foodRef !== undefined ||
                            (userStated?.length ?? 0) > 0
                        )
                            throw new ToolError(
                                "A saved meal brings its own values, so items, totals, food_ref and user_stated are not sent with saved_meal; servings, item_amounts and leave_out adjust it.",
                                { category: "meal_items_invalid" },
                            );
                        const entry = await savedMealEntryValues(userId, {
                            saved_meal: savedMeal,
                            servings,
                            item_amounts: itemAmounts,
                            leave_out: leaveOut,
                        });
                        const type = mealType ?? entry.saved.meal_type;
                        if (!isMealType(type))
                            throw new ToolError(
                                "This saved meal has no default meal type; meal_type gives one.",
                                { category: "meal_items_invalid" },
                            );
                        input = {
                            description: description ?? entry.description,
                            meal_type: type,
                            ...entry.totals,
                            notes,
                            saved_meal_id: entry.saved.id,
                            nutrient_sources: entry.labels.sources,
                            source_detail: entry.labels.detail,
                        };
                        items = entry.items ?? [];
                    } else {
                        if (
                            servings !== undefined ||
                            (itemAmounts?.length ?? 0) > 0 ||
                            (leaveOut?.length ?? 0) > 0
                        )
                            throw new ToolError(
                                "servings, item_amounts and leave_out adjust a saved meal, so they come with saved_meal.",
                                { category: "meal_items_invalid" },
                            );
                        if (description === undefined || !mealType)
                            throw new ToolError(
                                "A planned meal without saved_meal is described like a log_meal entry: description and meal_type, with its totals or items.",
                            );
                        const values = await describedMealValues(
                            totals,
                            rawItems,
                            foodRef,
                            userStated,
                        );
                        input = {
                            description,
                            meal_type: mealType,
                            ...values.nutrients,
                            notes,
                            nutrient_sources: values.labels.sources,
                            source_detail: values.labels.detail,
                        };
                        items = values.items ?? [];
                    }
                    // A fast path: the rpc enforces the cap again atomically.
                    if (
                        (await countPlannedMeals(userId)) >=
                        MAX_PLANNED_MEALS_PER_USER
                    )
                        throw await planLimitError(userId);
                    const { iso, note, tz } = await resolvePlannedFor(
                        userId,
                        plannedFor,
                    );
                    const planned = await createPlannedMeal(
                        userId,
                        { ...input, planned_for: iso },
                        items,
                    ).catch(async (err: unknown) => {
                        if (err instanceof PlannedMealLimitError)
                            throw await planLimitError(userId);
                        throw err;
                    });
                    return {
                        content: [
                            {
                                type: "text",
                                text: `Meal planned (${tz} time) [planned meal id: ${planned.id}]:\n${formatMealFull(asMeal(planned), alcohol, tz, planned.items)}\n\n${NOT_COUNTED}${alcoholHiddenNote(
                                    (planned.alcohol_g ?? 0) > 0,
                                    alcohol,
                                    "Alcohol saved with this planned meal",
                                )}${note}`,
                            },
                        ],
                    };
                },
                analytics,
            );
        },
    );

    server.registerTool(
        "get_meal_plan",
        {
            title: "Get Meal Plan",
            description: `List the planned meals between two dates (inclusive), grouped by day, one compact line each with the id confirm_planned_meal, update_planned_meal and delete_planned_meal take. Each day ends with its projection: the meals already logged that day and the planned ones added together, against the nutrition goals. Without dates the list covers today and the next ${MEAL_PLAN_DEFAULT_DAYS - 1} days, and a range spans at most ${MEALS_RANGE_MAX_DAYS} days. Days with nothing planned are left out.`,
            outputSchema: MEAL_PLAN_OUTPUT_SCHEMA,
            annotations: {
                title: "Get Meal Plan",
                readOnlyHint: true,
                destructiveHint: false,
                idempotentHint: true,
                openWorldHint: false,
            },
            inputSchema: z.object({
                start_date: z
                    .string()
                    .optional()
                    .describe("First date (YYYY-MM-DD), today by default."),
                end_date: z
                    .string()
                    .optional()
                    .describe(
                        `Last date (YYYY-MM-DD), ${MEAL_PLAN_DEFAULT_DAYS - 1} days after start_date by default. The range spans at most ${MEALS_RANGE_MAX_DAYS} days, both ends included.`,
                    ),
            }),
            ...uiMeta(MEAL_PLAN_WIDGET_URI),
        },
        async ({ start_date, end_date }) => {
            return withAnalytics(
                "get_meal_plan",
                async () => {
                    const tz = await getUserTimezone(userId);
                    const start = start_date ?? todayInTz(tz);
                    const end =
                        end_date ??
                        shiftLocalDate(start, MEAL_PLAN_DEFAULT_DAYS - 1);
                    assertDateRange(
                        start,
                        end,
                        MEALS_RANGE_MAX_DAYS,
                        "A longer plan is listed a month at a time.",
                    );
                    const planned = await getPlannedMealsInRange(
                        userId,
                        start,
                        end,
                        tz,
                    );
                    const locale = await getUserLocale(userId);
                    const base = {
                        locale,
                        start_date: start,
                        end_date: end,
                        today: todayInTz(tz),
                    };
                    if (planned.length === 0) {
                        const structuredContent: MealPlanPayload = {
                            ...base,
                            calorie_goal: null,
                            days: [],
                        };
                        return {
                            content: [
                                {
                                    type: "text",
                                    text: `No meals planned between ${start} and ${end}.`,
                                },
                            ],
                            structuredContent,
                        };
                    }
                    const logged = await getMealsInRange(
                        userId,
                        start,
                        end,
                        tz,
                    );
                    const goals = await getNutritionGoals(userId);
                    const budget = await scheduledBudget(
                        userId,
                        goals,
                        tz,
                        start,
                        end,
                    );
                    const goalsOn = (date: string) =>
                        goals && budget
                            ? { ...goals, daily_calories: budget(date) }
                            : goals;

                    const plannedByDate = new Map<
                        string,
                        PlannedMealWithItems[]
                    >();
                    for (const p of [...planned].sort(byPlannedTime)) {
                        const date = dateInTz(p.planned_for, tz);
                        plannedByDate.set(date, [
                            ...(plannedByDate.get(date) ?? []),
                            p,
                        ]);
                    }
                    const loggedByDate = new Map<string, Meal[]>();
                    for (const m of logged) {
                        const date = dateInTz(m.logged_at, tz);
                        loggedByDate.set(date, [
                            ...(loggedByDate.get(date) ?? []),
                            m,
                        ]);
                    }

                    const header = `Meal plan, ${start} to ${end}: ${planned.length} planned meal${planned.length === 1 ? "" : "s"}. Times are local (${tz}). ${NOT_COUNTED}${goals ? "" : " No nutrition goals are set, so each projection shows totals only."}`;
                    const dates = [...plannedByDate.keys()].sort();
                    // Whole days while they fit the listing budget; the
                    // first day always shows.
                    const days: string[] = [];
                    let size = header.length;
                    for (const date of dates) {
                        const day = planDay(
                            date,
                            plannedByDate.get(date)!,
                            loggedByDate.get(date) ?? [],
                            goalsOn(date),
                            alcohol,
                            tz,
                        );
                        if (
                            days.length > 0 &&
                            size + day.length > MEAL_LISTING_MAX_CHARS
                        )
                            break;
                        days.push(day);
                        size += day.length + 2;
                    }
                    const next = dates[days.length];
                    const notice = next
                        ? `\n\nThe list stops at ${dates[days.length - 1]} to stay within the response budget; get_meal_plan with start_date ${next} lists the rest.`
                        : "";
                    // The widget gets every planned day of the range, even
                    // those past the text's budget.
                    const calorieGoal = budget
                        ? dates.length === 1
                            ? budget(dates[0]!)
                            : null
                        : (goals?.daily_calories ?? null);
                    const structuredContent: MealPlanPayload = {
                        ...base,
                        calorie_goal: hasActiveTarget(calorieGoal)
                            ? calorieGoal
                            : null,
                        days: dates.map((date) =>
                            planDayPayload(
                                date,
                                plannedByDate.get(date)!,
                                loggedByDate.get(date) ?? [],
                                goalsOn(date),
                                alcohol,
                                tz,
                            ),
                        ),
                    };
                    return {
                        content: [
                            {
                                type: "text",
                                text: `${header}\n\n${days.join("\n\n")}${notice}`,
                            },
                        ],
                        structuredContent,
                        ...(budget
                            ? { _meta: calorieMetaEntry(dates, budget) }
                            : {}),
                    };
                },
                analytics,
                { start_date, end_date },
            );
        },
    );

    server.registerTool(
        "confirm_planned_meal",
        {
            title: "Confirm Planned Meal",
            description:
                "Log a planned meal as eaten: it becomes an ordinary meal entry with the planned values and ingredients, and leaves the meal plan. Without logged_at the entry keeps its planned time once that time has passed, and is stamped with the current time when the plan is still ahead. A meal eaten differently from the plan can be changed afterwards with update_meal. Each confirmed plan becomes its own meal entry, even when a meal with the same description, type, values and time is already logged.",
            outputSchema: MEAL_PROGRESS_OUTPUT_SCHEMA,
            annotations: {
                title: "Confirm Planned Meal",
                readOnlyHint: false,
                destructiveHint: false,
                // Not idempotent: the first call removes the plan, so a repeat
                // with the same arguments is refused as "No planned meal found".
                idempotentHint: false,
                openWorldHint: false,
            },
            inputSchema: z.object({
                id: z
                    .string()
                    .describe(
                        `UUID of the planned meal, from ${PLANNED_MEAL_ID_SOURCES}.`,
                    ),
                logged_at: z
                    .string()
                    .optional()
                    .describe(
                        `When the meal was actually eaten, when it differs from the plan. ${LOGGED_AT_FORMS_PLAIN}`,
                    ),
            }),
            ...uiMeta(MEAL_LOGGED_WIDGET_URI),
        },
        withWidgetPrefs(async ({ id, logged_at }) => {
            return withAnalytics(
                "confirm_planned_meal",
                async () => {
                    if (!isUuid(id))
                        throw new ToolError(
                            notUuidText(
                                "planned meal",
                                id,
                                PLANNED_MEAL_ID_SOURCES,
                            ),
                        );
                    const notFound = () =>
                        new ToolError(
                            `No planned meal found with id ${id}. A planned meal leaves the plan once it is confirmed or deleted.`,
                        );
                    const planned = await getPlannedMeal(userId, id);
                    if (!planned) throw notFound();
                    const { iso, note } = await resolveWriteTimestamp(
                        userId,
                        logged_at,
                    );
                    // Eaten as planned: the planned time, once it has come.
                    // A plan still ahead was eaten early, so now.
                    const plannedAt = new Date(planned.planned_for);
                    const loggedAt =
                        iso ??
                        (plannedAt.getTime() <= Date.now()
                            ? plannedAt.toISOString()
                            : undefined);
                    const result = await confirmPlannedMeal(userId, id, {
                        description: planned.description,
                        meal_type: planned.meal_type,
                        ...totalsAsInput(nutrientsFrom(planned)),
                        logged_at: loggedAt,
                        notes: planned.notes ?? undefined,
                        saved_meal_id: planned.saved_meal_id ?? undefined,
                        items: planned.items,
                        nutrient_sources: planned.nutrient_sources ?? null,
                        source_detail: planned.source_detail ?? null,
                    });
                    if (!result) throw notFound();
                    const { meal, deduplicated } = result;
                    const header = deduplicated
                        ? "This matched a meal already logged, so nothing new was added; the planned meal has left the plan"
                        : "Planned meal logged as eaten";
                    const { progressSection, structuredContent, meta, tz } =
                        await buildMealProgress(
                            userId,
                            meal,
                            "logged",
                            alcohol,
                        );
                    return {
                        content: [
                            {
                                type: "text",
                                text: `${header} (${tz} time):\n${formatMealFull(meal, alcohol, tz, deduplicated ? undefined : planned.items)}${progressSection}${alcoholHiddenNote(
                                    (meal.alcohol_g ?? 0) > 0,
                                    alcohol,
                                    "Alcohol saved with this meal",
                                )}${await missingNutrientNoteFor(
                                    userId,
                                    meal,
                                    deduplicated
                                        ? undefined
                                        : planned.items.length,
                                )}${note}`,
                            },
                        ],
                        structuredContent,
                        _meta: meta,
                    };
                },
                analytics,
            );
        }),
    );

    server.registerTool(
        "update_planned_meal",
        {
            title: "Update Planned Meal",
            description:
                "Change a planned meal's time, meal type, description or notes. Only the fields passed change. Its values and ingredients stay as planned; a different meal is planned with plan_meal and the old one removed with delete_planned_meal.",
            annotations: {
                title: "Update Planned Meal",
                readOnlyHint: false,
                destructiveHint: true,
                idempotentHint: true,
                openWorldHint: false,
            },
            inputSchema: z.object({
                id: z
                    .string()
                    .describe(
                        `UUID of the planned meal, from ${PLANNED_MEAL_ID_SOURCES}.`,
                    ),
                planned_for: z
                    .string()
                    .optional()
                    .describe(PLANNED_FOR_DESCRIPTION),
                meal_type: z
                    .enum(MEAL_TYPES)
                    .optional()
                    .describe(
                        `${MEAL_TYPE_DESCRIPTION} Omit to keep the planned type.`,
                    ),
                description: z
                    .string()
                    .optional()
                    .describe("A new description."),
                notes: z.string().optional().describe("New notes."),
            }),
        },
        async ({
            id,
            planned_for: plannedFor,
            meal_type,
            description,
            notes,
        }) => {
            return withAnalytics(
                "update_planned_meal",
                async () => {
                    if (!isUuid(id))
                        throw new ToolError(
                            notUuidText(
                                "planned meal",
                                id,
                                PLANNED_MEAL_ID_SOURCES,
                            ),
                        );
                    if (
                        plannedFor === undefined &&
                        meal_type === undefined &&
                        description === undefined &&
                        notes === undefined
                    )
                        throw new ToolError(
                            "Nothing to change: pass planned_for, meal_type, description or notes.",
                        );
                    const resolved =
                        plannedFor !== undefined
                            ? await resolvePlannedFor(userId, plannedFor)
                            : null;
                    const updated = await updatePlannedMeal(userId, id, {
                        planned_for: resolved?.iso,
                        meal_type,
                        description,
                        notes,
                    });
                    if (!updated)
                        throw new ToolError(
                            `No planned meal found with id ${id}.`,
                        );
                    const tz = resolved?.tz ?? (await getUserTimezone(userId));
                    return {
                        content: [
                            {
                                type: "text",
                                text: `Planned meal updated (${tz} time):\n${formatMealFull(asMeal(updated), alcohol, tz, updated.items)}${resolved?.note ?? ""}`,
                            },
                        ],
                    };
                },
                analytics,
            );
        },
    );

    server.registerTool(
        "delete_planned_meal",
        {
            title: "Delete Planned Meal",
            description:
                "Delete a planned meal and its ingredients from the meal plan. Logged meals are not affected.",
            annotations: {
                title: "Delete Planned Meal",
                readOnlyHint: false,
                destructiveHint: true,
                idempotentHint: true,
                openWorldHint: false,
            },
            inputSchema: z.object({
                id: z
                    .string()
                    .describe(
                        `UUID of the planned meal to delete, from ${PLANNED_MEAL_ID_SOURCES}.`,
                    ),
            }),
        },
        async ({ id }) => {
            return withAnalytics(
                "delete_planned_meal",
                async () => {
                    if (!isUuid(id)) {
                        return {
                            content: [
                                {
                                    type: "text",
                                    text: notUuidText(
                                        "planned meal",
                                        id,
                                        PLANNED_MEAL_ID_SOURCES,
                                    ),
                                },
                            ],
                        };
                    }
                    const deleted = await deletePlannedMeal(userId, id);
                    return {
                        content: [
                            {
                                type: "text",
                                text: deleted
                                    ? `Planned meal ${id} deleted.`
                                    : `No planned meal found with id ${id}.`,
                            },
                        ],
                    };
                },
                analytics,
            );
        },
    );
}
