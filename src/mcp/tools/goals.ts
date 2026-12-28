import {
    REBALANCE_ACTION,
    rebalanceSummary,
    formatRebalanceGoals,
    writeRebalance,
} from "../rebalance.js";
import { z } from "zod";
import {
    activityByDate,
    activityDayLine,
    activityRangeLine,
    countedActivity,
    sumActivity,
    type ActivityTotals,
} from "../../activity.js";
import { addedSugarExtra, buildAddedSugarMeta } from "../../added-sugar.js";
import { withAnalytics } from "../../analytics.js";
import { ToolError } from "../../errors.js";
import {
    averageTarget,
    isActiveGoal,
    mergeWeekdayGoals,
    scheduledColumns,
    type DailyGoalColumn,
    type GoalSchedule,
    type WeekdayGoals,
} from "../../goals-history.js";
import {
    dateDiffDays,
    dayCarries,
    type PartialNutrient,
} from "../../insights.js";
import { type MealItemValues } from "../../meal-items.js";
import { buildMealTimesMeta } from "../../meal-times.js";
import {
    buildSaturatedFatMeta,
    saturatedFatExtra,
    transFatExtra,
} from "../../saturated-fat.js";
import { buildSodiumMeta, sodiumExtra } from "../../sodium.js";
import {
    getActivityInRange,
    getLatestWeight,
    getMealItems,
    getMealsByDate,
    getMealsInRange,
    getNutritionGoals,
    getPreferredWeightUnit,
    getProfile,
    getUserLocale,
    getUserTimezone,
    getWaterByDate,
    getWaterInRange,
    localeFromProfile,
    preferredWeightUnitFromProfile,
    timezoneFromProfile,
    upsertNutritionGoals,
    type Meal,
    type NutritionGoals,
    type WaterEntry,
    type WeightEntry,
} from "../../supabase.js";
import { dateInTz, todayInTz } from "../../tz.js";
import {
    formatWeight,
    fromGrams,
    toGrams,
    type WeightUnit,
} from "../../units.js";
import {
    GOAL_PROGRESS_WIDGET_URI,
    MAX_CALORIES,
    MAX_GOAL_G,
    MAX_GOAL_MG,
    MAX_WATER_ML,
    SUMMARY_RANGE_MAX_DAYS,
    SUMMARY_WIDGET_URI,
} from "../constants.js";
import type { ToolContext } from "../context.js";
import {
    alcoholHiddenNote,
    ceilingAverageLine,
    formatGoals,
    formatProgress,
    loggedDayAverageNote,
} from "../formatters.js";
import {
    assertCalendarDate,
    assertDateRange,
    assertPlausibleWeight,
    goalDayMetaEntry,
    mealItemsMetaEntry,
    resolveWriteWeightUnit,
} from "../helpers.js";
import {
    blankStringAsAbsent,
    DRINK_UNIT_FIELD,
    GOALS_ITEM,
    TOTALS_ITEM,
    goalsPayloadOf,
    totalsPayloadOf,
} from "../schemas.js";
import {
    ADDED_SUGAR_META_KEY,
    MEAL_BREAKDOWN_ITEM,
    MEAL_BREAKDOWN_TOP_N,
    MEAL_CONTRIBUTORS_META_KEY,
    MEAL_TIMES_META_KEY,
    SATURATED_FAT_META_KEY,
    SODIUM_META_KEY,
    activityMetaEntry,
    emptyMealContributors,
    emptyTotals,
    goalsForDate,
    goalTargetsMeta,
    readGoalSchedule,
    mealBreakdown,
    nutrientPresence,
    pastDayGoalHistory,
    rangeAverages,
    sumMeals,
    sumWater,
    topMealBreakdown,
    type DailyTotals,
    type NutrientPresence,
} from "../totals.js";

const WEEKDAY_KEY = z.enum(["1", "2", "3", "4", "5", "6", "7"]);

// One weekday's targets. Bounded as the valid_weekday_goals check in the
// database bounds them, so a value it would refuse never reaches it: a target to
// reach is above 0, a limit may be 0. Strict, so a misspelled goal is refused
// rather than dropped.
const toReach = (max: number) => z.number().min(0.01).max(max).nullish();
const limit = (max: number) => z.number().min(0).max(max).nullish();
const WEEKDAY_TARGETS = z.strictObject({
    daily_calories: z.number().int().positive().max(MAX_CALORIES).nullish(),
    daily_protein_g: toReach(MAX_GOAL_G),
    daily_carbs_g: toReach(MAX_GOAL_G),
    daily_fat_g: toReach(MAX_GOAL_G),
    daily_saturated_fat_g: limit(MAX_GOAL_G),
    daily_fiber_g: toReach(MAX_GOAL_G),
    daily_sugar_g: limit(MAX_GOAL_G),
    daily_added_sugar_g: limit(MAX_GOAL_G),
    daily_alcohol_g: limit(MAX_GOAL_G),
    daily_caffeine_mg: limit(MAX_GOAL_MG),
    daily_sodium_mg: limit(MAX_GOAL_MG),
    daily_water_ml: z.number().int().positive().max(MAX_WATER_ML).nullish(),
} satisfies Record<DailyGoalColumn, z.ZodType>);

// Two decimals, like the numeric goal columns, so a stored override and a
// stored default of the same amount are the same number.
const round2 = (n: number) => Math.round(n * 100) / 100;

function roundTargets(
    targets: z.infer<typeof WEEKDAY_TARGETS>,
): Partial<Record<DailyGoalColumn, number | null>> {
    return Object.fromEntries(
        Object.entries(targets)
            .filter(([, v]) => v !== undefined)
            .map(([k, v]) => [k, v == null ? null : round2(v)]),
    );
}

/** A day's active-calories line on its own row, or nothing for a day without
 *  activity. */
function activityText(
    totals: ActivityTotals | undefined,
    intakeKcal: number | null,
    goals: Pick<NutritionGoals, "daily_calories"> | null,
): string {
    if (!totals) return "";
    return `\n${activityDayLine({
        totals,
        intakeKcal,
        goalKcal: goals?.daily_calories ?? null,
    })}`;
}

/** get_nutrition_summary's text for a range with no meals or water: that, and
 *  whatever activity there was. */
function emptySummaryText(
    start: string,
    end: string,
    activitySections: string[],
    activityNote: string,
): string {
    const emptyText = `No meals or water logged between ${start} and ${end}.`;
    return activitySections.length > 0
        ? `${emptyText}\n\n${activitySections.join("\n\n")}${activityNote}`
        : emptyText;
}

/** get_nutrition_summary's text for one logged day: its heading, the totals
 *  against that day's goals, and its activity. */
function loggedDaySection(
    day: {
        date: string;
        meals: Meal[];
        totals: DailyTotals;
        present: NutrientPresence;
        activity: ActivityTotals | undefined;
    },
    goals: NutritionGoals | null,
    alcohol: ToolContext["alcohol"],
): string {
    const { date, meals, totals, present, activity } = day;
    const header = `## ${date} (${meals.length} meal${meals.length === 1 ? "" : "s"})`;
    const activityLine = activityText(
        activity,
        meals.length > 0 ? totals.calories : null,
        goals,
    );
    return `${header}\n${formatProgress(totals, goals, alcohol, present)}${activityLine}`;
}

/** The limit an average is read against: the mean over the same days when a
 *  weekday overrides it. */
function averageLimit(
    goals: NutritionGoals | null,
    schedule: GoalSchedule | undefined,
    column: DailyGoalColumn,
    dates: string[],
): number | null {
    const target = schedule?.target(column);
    if (!target || !dates.length) return goals?.[column] ?? null;
    const mean = averageTarget(dates, target, column);
    if (mean == null) return null;
    // At the precision the average beside it prints at.
    return column.endsWith("_mg")
        ? Math.round(mean)
        : Math.round(mean * 10) / 10;
}

/** Meals and water by local date. Every date with either has an entry in
 *  `byDate`, an empty one when only water was logged. */
function groupByDate(
    meals: Meal[],
    water: WaterEntry[],
    tz: string,
): { byDate: Map<string, Meal[]>; waterByDate: Map<string, number> } {
    const byDate = new Map<string, Meal[]>();
    for (const meal of meals) {
        const date = dateInTz(meal.logged_at, tz);
        const existing = byDate.get(date) ?? [];
        existing.push(meal);
        byDate.set(date, existing);
    }
    const waterByDate = new Map<string, number>();
    for (const entry of water) {
        const date = dateInTz(entry.logged_at, tz);
        waterByDate.set(date, (waterByDate.get(date) ?? 0) + entry.amount_ml);
        if (!byDate.has(date)) byDate.set(date, []);
    }
    return { byDate, waterByDate };
}

type RecordedDays = ReturnType<typeof rangeAverages>["recordedDays"];

const COVERAGE_LABELS: readonly (readonly [keyof RecordedDays, string])[] = [
    ["fiber_g", "fiber"],
    ["sugar_g", "sugar"],
    ["added_sugar_g", "added sugar"],
    ["saturated_fat_g", "saturated fat"],
    ["alcohol_g", "alcohol"],
    ["caffeine_mg", "caffeine"],
    ["sodium_mg", "sodium"],
];

/** Don't pass a partial average off as a full one. Terse: only nutrients that
 *  were recorded on SOME but not all of the logged days get a mention (none at
 *  all is already silent, since those lines are suppressed per day). Alcohol
 *  needs its opt-in; caffeine has none to check, only the data. */
function partialCoverageNote(
    recordedDays: RecordedDays,
    loggedDays: number,
    alcohol: ToolContext["alcohol"],
): string {
    const partial = COVERAGE_LABELS.filter(
        ([nutrient]) =>
            (nutrient !== "alcohol_g" || alcohol) &&
            recordedDays[nutrient] > 0 &&
            recordedDays[nutrient] < loggedDays,
    ).map(([nutrient, label]) => `${label} ${recordedDays[nutrient]}`);
    return partial.length
        ? `\n\n(Averaged over the days that record each figure, not all ${loggedDays}: ${partial.join(", ")}.)`
        : "";
}

/** The target weight set_nutrition_goals stores: the current one when omitted,
 *  none when cleared. */
async function targetWeightGrams(
    userId: string,
    target: number | null | undefined,
    unit: WeightUnit | undefined,
    existing: NutritionGoals | null,
): Promise<number | null> {
    if (target === undefined) return existing?.target_weight_g ?? null;
    if (target === null) return null;
    // Only demand a unit when actually writing a numeric target.
    const writeUnit = await resolveWriteWeightUnit(userId, unit);
    const grams = toGrams(target, writeUnit);
    assertPlausibleWeight(grams, writeUnit);
    return grams;
}

type DailyDefaults = Partial<Record<DailyGoalColumn, number | null>>;

/** The daily defaults after a call: an omitted goal keeps its stored value, and
 *  null clears one. */
function mergeDailyGoals(
    args: DailyDefaults,
    existing: NutritionGoals | null,
): Record<DailyGoalColumn, number | null> {
    const merged = (column: DailyGoalColumn): number | null => {
        const given = args[column];
        return given === undefined ? (existing?.[column] ?? null) : given;
    };
    return {
        daily_calories: merged("daily_calories"),
        daily_protein_g: merged("daily_protein_g"),
        daily_carbs_g: merged("daily_carbs_g"),
        daily_fat_g: merged("daily_fat_g"),
        daily_saturated_fat_g: merged("daily_saturated_fat_g"),
        daily_fiber_g: merged("daily_fiber_g"),
        daily_sugar_g: merged("daily_sugar_g"),
        daily_added_sugar_g: merged("daily_added_sugar_g"),
        daily_alcohol_g: merged("daily_alcohol_g"),
        daily_caffeine_mg: merged("daily_caffeine_mg"),
        daily_sodium_mg: merged("daily_sodium_mg"),
        daily_water_ml: merged("daily_water_ml"),
    };
}

/** A daily default as its column stores it: calories and water are integers. */
function asStoredGoal(column: DailyGoalColumn, value: number): number {
    return column === "daily_calories" || column === "daily_water_ml"
        ? Math.round(value)
        : round2(value);
}

/** The goals a weekday overrides that have no daily default. An override is the
 *  exception to a default, so it needs one: judged as the column will store it. */
function columnsWithoutDefault(
    schedule: WeekdayGoals | null,
    defaults: DailyDefaults,
): DailyGoalColumn[] {
    return [...scheduledColumns({ weekday_goals: schedule })].filter(
        (column) => {
            const value = defaults[column];
            return !isActiveGoal(
                column,
                value == null ? null : asStoredGoal(column, value),
            );
        },
    );
}

/** get_goal_progress's weight line: the latest weight against the target, or
 *  whichever of the two there is. */
function weightText(
    latest: WeightEntry | null,
    targetG: number | null,
    unit: WeightUnit,
    tz: string,
): string {
    if (!latest)
        return targetG === null
            ? ""
            : `\nWeight: no entries yet (target ${formatWeight(targetG, unit)}). The user can log one with log_weight.`;
    const loggedOn = dateInTz(latest.logged_at, tz);
    const current = formatWeight(latest.weight_g, unit);
    if (targetG === null)
        return `\nWeight: ${current} (last logged ${loggedOn})`;
    const delta = latest.weight_g - targetG;
    const remaining = fromGrams(Math.abs(delta), unit);
    const goalStr =
        remaining === 0
            ? "at target"
            : `${remaining} ${unit} ${delta > 0 ? "to lose" : "to gain"}`;
    return `\nWeight: ${current} / ${formatWeight(targetG, unit)} target (${goalStr}, last logged ${loggedOn})`;
}

/** The same weight metric for the goal-progress widget, in display units; null
 *  with neither a weight nor a target. */
function weightPayloadOf(
    latest: WeightEntry | null,
    targetG: number | null,
    unit: WeightUnit,
    tz: string,
) {
    if (!latest && targetG === null) return null;
    return {
        current: latest ? fromGrams(latest.weight_g, unit) : null,
        target: targetG === null ? null : fromGrams(targetG, unit),
        unit,
        logged_on: latest ? dateInTz(latest.logged_at, tz) : null,
    };
}

export function registerGoalsTools(ctx: ToolContext): void {
    const { server, userId, alcohol, analytics, uiMeta, withWidgetPrefs } = ctx;
    server.registerTool(
        "get_nutrition_summary",
        {
            title: "Get Nutrition Summary",
            description: `Get daily nutrition totals for a date range. Renders an interactive dashboard (macro tiles vs. goals and a per-day breakdown) in clients that support MCP Apps UI, and returns the same data as text elsewhere. The range can span at most ${SUMMARY_RANGE_MAX_DAYS} days; get_trends covers longer periods. Figures are estimates, not medical or dietary advice.`,
            annotations: {
                title: "Get Nutrition Summary",
                readOnlyHint: true,
                destructiveHint: false,
                idempotentHint: true,
                openWorldHint: false,
            },
            inputSchema: z.object({
                start_date: z.string().describe("Start date (YYYY-MM-DD)"),
                end_date: z
                    .string()
                    .describe(
                        `End date (YYYY-MM-DD). The range spans at most ${SUMMARY_RANGE_MAX_DAYS} days, both ends included.`,
                    ),
            }),
            outputSchema: z.object({
                start_date: z.string(),
                end_date: z.string(),
                logged_days: z.number(),
                // The calendar length of the window, so a consumer can see the
                // denominator behind `averages` for itself: these are per
                // LOGGED day, while get_trends divides the same nutrients by
                // all `days_in_range` days (issue #70). Without both numbers a
                // client cannot tell a full month from a fortnight of gaps.
                days_in_range: z.number(),
                drink_unit: DRINK_UNIT_FIELD,
                // The widget's UI language (get_language / set_language),
                // resolved server-side so the dashboard renders its own
                // labels in it without a second round trip. Not the language
                // of `content` above — that stays whatever the model uses.
                // z.string(), not z.enum(SITE_LOCALES): SITE_LOCALES is a
                // `readonly SiteLocale[]`, not a literal tuple, and this is
                // an output-only field — getUserLocale's own fallback is
                // what actually guarantees a known code.
                locale: z.string(),
                goals: GOALS_ITEM.nullable(),
                averages: TOTALS_ITEM,
                // How many of `logged_days` actually record each of the
                // post-launch nutrients — the denominator behind `averages` for
                // them, so a consumer can say "5 of 30 days" instead of passing
                // a partial average off as a full one. 0 means the window has no
                // data for it at all and its average is not a figure. Alcohol is
                // null when tracking is off, like every other alcohol field;
                // caffeine has no such flag, so its count is always a number
                // (0 being how a consumer sees "never recorded").
                recorded_days: z.object({
                    fiber_g: z.number(),
                    sugar_g: z.number(),
                    alcohol_g: z.number().nullable(),
                    caffeine_mg: z.number(),
                }),
                days: z.array(
                    TOTALS_ITEM.extend({
                        date: z.string(),
                        meal_count: z.number(),
                    }),
                ),
                // The top MEAL_BREAKDOWN_TOP_N meals per metric (their union,
                // in logged order), not every meal in the window — see
                // topMealBreakdown. The true per-metric counts travel in the
                // result's _meta under MEAL_CONTRIBUTORS_META_KEY, NOT here:
                // this schema is frozen (pinned by src/output-schemas.frozen.json,
                // checked by the "output schemas are frozen once deployed"
                // tests in src/mcp.test.ts), because hosts validate
                // structuredContent against a cached copy of it and every Zod
                // object is additionalProperties:false.
                meals: z.array(MEAL_BREAKDOWN_ITEM),
            }),
            // Link the tool to its dashboard UI (MCP Apps).
            ...uiMeta(SUMMARY_WIDGET_URI),
        },
        withWidgetPrefs(async ({ start_date, end_date }) => {
            return withAnalytics(
                "get_nutrition_summary",
                async () => {
                    assertDateRange(
                        start_date,
                        end_date,
                        SUMMARY_RANGE_MAX_DAYS,
                        "For a longer period use get_trends (rolling averages and streaks over up to 365 days), or split the range into quarterly calls.",
                    );
                    // Sized with insights.ts's own arithmetic (the function
                    // buildDailyBuckets lays its buckets out with), so the two
                    // tools cannot disagree about how long a window is.
                    // assertDateRange above guarantees start <= end.
                    const daysInRange = dateDiffDays(start_date, end_date) + 1;
                    const tz = await getUserTimezone(userId);
                    const locale = await getUserLocale(userId);
                    const [meals, water, activity, currentGoals, goalHistory] =
                        await Promise.all([
                            getMealsInRange(userId, start_date, end_date, tz),
                            getWaterInRange(userId, start_date, end_date, tz),
                            getActivityInRange(
                                userId,
                                start_date,
                                end_date,
                                tz,
                            ).then((rows) => countedActivity(rows, tz)),
                            getNutritionGoals(userId),
                            pastDayGoalHistory(
                                userId,
                                start_date === end_date ? start_date : null,
                                tz,
                            ),
                        ]);
                    const schedule =
                        start_date === end_date
                            ? undefined
                            : await readGoalSchedule(
                                  userId,
                                  currentGoals,
                                  tz,
                                  start_date,
                                  undefined,
                                  end_date,
                              );
                    const goals =
                        start_date === end_date
                            ? goalsForDate(
                                  userId,
                                  start_date,
                                  tz,
                                  currentGoals,
                                  goalHistory,
                              )
                            : currentGoals;
                    const goalsOn = (date: string) =>
                        goals && { ...goals, ...schedule?.on(date) };
                    const activityByDay = activityByDate(activity, tz);
                    const goalsPayload = goalsPayloadOf(goals, alcohol);

                    // Activity alone never makes a day logged: logged_days and
                    // the averages count meal or water days only, as before
                    // active calories existed. Activity-only days get a text
                    // section (and the range activity line), not a day entry.
                    const activityOnlySection = (date: string): string => {
                        const line = activityText(
                            activityByDay.get(date),
                            null,
                            goalsOn(date),
                        );
                        return `## ${date} (0 meals)${line}`;
                    };
                    // Across a range, the window's activity totals and the daily
                    // average; a single day already has its own line above.
                    const activityNote =
                        activity.length > 0 && start_date !== end_date
                            ? `\n\n${activityRangeLine({
                                  totals: sumActivity(activity),
                                  activeDays: activityByDay.size,
                                  daysInRange,
                              })}`
                            : "";

                    const plan = await rebalanceSummary(
                        userId,
                        currentGoals,
                        tz,
                        start_date,
                        start_date === end_date && (ctx.canSetGoals ?? true),
                        sumMeals(meals).calories,
                        activityByDay.get(start_date)?.credited_kcal ?? 0,
                    );
                    if (meals.length === 0 && water.length === 0) {
                        const activitySections = [...activityByDay.keys()]
                            .sort()
                            .map(activityOnlySection);
                        return {
                            content: [
                                {
                                    type: "text",
                                    text:
                                        emptySummaryText(
                                            start_date,
                                            end_date,
                                            activitySections,
                                            activityNote,
                                        ) + plan.text,
                                },
                            ],
                            structuredContent: {
                                start_date,
                                end_date,
                                logged_days: 0,
                                days_in_range: daysInRange,
                                drink_unit: alcohol,
                                locale,
                                goals: goalsPayload,
                                averages: totalsPayloadOf(
                                    emptyTotals(),
                                    alcohol,
                                    // Nothing logged, so nothing recorded
                                    // caffeine: null, not a 0 mg average.
                                    false,
                                ),
                                recorded_days: {
                                    fiber_g: 0,
                                    sugar_g: 0,
                                    alcohol_g: alcohol ? 0 : null,
                                    caffeine_mg: 0,
                                },
                                days: [],
                                meals: [],
                            },
                            _meta: {
                                ...plan.meta,
                                [MEAL_CONTRIBUTORS_META_KEY]:
                                    emptyMealContributors(alcohol),
                                [ADDED_SUGAR_META_KEY]: buildAddedSugarMeta({
                                    goal: goals?.daily_added_sugar_g,
                                    days: {},
                                    meals: [],
                                    contributorsOf: [],
                                }),
                                [SATURATED_FAT_META_KEY]: buildSaturatedFatMeta(
                                    {
                                        goal: goals?.daily_saturated_fat_g,
                                        days: {},
                                        meals: [],
                                    },
                                ),
                                [SODIUM_META_KEY]: buildSodiumMeta({
                                    goal: goals?.daily_sodium_mg,
                                    days: {},
                                    meals: [],
                                }),
                                [MEAL_TIMES_META_KEY]: buildMealTimesMeta(
                                    [],
                                    tz,
                                ),
                                // No activity can reach this path, so this is
                                // empty; it keeps every return path alike.
                                ...activityMetaEntry(activityByDay),
                            },
                        };
                    }

                    // Group by date (local to user timezone)
                    const { byDate, waterByDate } = groupByDate(
                        meals,
                        water,
                        tz,
                    );
                    const sections: string[] = [];
                    const days: Array<
                        ReturnType<typeof totalsPayloadOf> & {
                            date: string;
                            meal_count: number;
                        }
                    > = [];
                    const perDay: Array<{
                        meals: Meal[];
                        totals: DailyTotals;
                    }> = [];
                    // Every logged day, plus the activity-only days, which
                    // get a text section but no entry in days or logged_days.
                    const sectionDates = [
                        ...new Set([...byDate.keys(), ...activityByDay.keys()]),
                    ].sort();
                    for (const date of sectionDates) {
                        const dateMeals = byDate.get(date);
                        if (!dateMeals) {
                            sections.push(activityOnlySection(date));
                            continue;
                        }
                        const totals = sumMeals(dateMeals);
                        totals.water_ml = waterByDate.get(date) ?? 0;
                        // Which nutrients this day actually recorded, so a
                        // pre-feature day neither prints "Fiber: 0g" nor drags
                        // the range average down towards zero.
                        const present = nutrientPresence(dateMeals);
                        sections.push(
                            loggedDaySection(
                                {
                                    date,
                                    meals: dateMeals,
                                    totals,
                                    present,
                                    activity: activityByDay.get(date),
                                },
                                goalsOn(date),
                                alcohol,
                            ),
                        );
                        days.push({
                            date,
                            meal_count: dateMeals.length,
                            ...totalsPayloadOf(
                                totals,
                                alcohol,
                                present.caffeine_mg,
                            ),
                        });
                        perDay.push({ meals: dateMeals, totals });
                    }

                    // Per-day means, rounded by totalsPayloadOf like every other
                    // payload (water stays whole millilitres there). See
                    // rangeAverages for which denominator each nutrient uses.
                    const { averages: rawAverages, recordedDays } =
                        rangeAverages(perDay);
                    const averages = totalsPayloadOf(
                        rawAverages,
                        alcohol,
                        // A window where no day recorded caffeine has no
                        // caffeine average to report — coveredDailyAverage
                        // returns 0 over 0 days, which is not a figure.
                        recordedDays.caffeine_mg > 0,
                    );

                    // Added sugar does not rank rows of its own: that would
                    // change structuredContent.meals for every host, _meta or
                    // not. Its list draws from the kept rows that carry a
                    // value plus _meta's `extra` — its own top N that the
                    // kept rows miss (addedSugarExtra) — and its exact
                    // "N more" comes from _meta's contributors.
                    const rows = mealBreakdown(meals, tz, alcohol);
                    const breakdown = topMealBreakdown(rows, alcohol);
                    const keptMeals = breakdown.kept.map((i) => meals[i]!);
                    // Items only for the kept rows (at most 64), never the
                    // whole window; the added-sugar `extra` rows get none.
                    const itemsEntry = await mealItemsMetaEntry(
                        userId,
                        keptMeals,
                        alcohol,
                    );

                    const datesWith = (nutrient: PartialNutrient) =>
                        days
                            .filter((_, i) =>
                                dayCarries(perDay[i]!.meals, nutrient),
                            )
                            .map((day) => day.date);
                    const footer =
                        ceilingAverageLine(
                            "Added sugar",
                            rawAverages.added_sugar_g,
                            recordedDays.added_sugar_g,
                            days.length,
                            averageLimit(
                                goals,
                                schedule,
                                "daily_added_sugar_g",
                                datesWith("added_sugar_g"),
                            ),
                        ) +
                        ceilingAverageLine(
                            "Saturated fat",
                            rawAverages.saturated_fat_g,
                            recordedDays.saturated_fat_g,
                            days.length,
                            averageLimit(
                                goals,
                                schedule,
                                "daily_saturated_fat_g",
                                datesWith("saturated_fat_g"),
                            ),
                        ) +
                        // Whole milligrams, like every mg figure in the text.
                        ceilingAverageLine(
                            "Sodium",
                            Math.round(rawAverages.sodium_mg),
                            recordedDays.sodium_mg,
                            days.length,
                            averageLimit(
                                goals,
                                schedule,
                                "daily_sodium_mg",
                                datesWith("sodium_mg"),
                            ),
                            " mg",
                        ) +
                        partialCoverageNote(
                            recordedDays,
                            days.length,
                            alcohol,
                        ) +
                        loggedDayAverageNote(days.length, daysInRange) +
                        (goals
                            ? ""
                            : "\n\n(Tip: set daily targets with set_nutrition_goals to see progress percentages.)");

                    return {
                        content: [
                            {
                                type: "text",
                                text:
                                    sections.join("\n\n") +
                                    activityNote +
                                    footer +
                                    plan.text,
                            },
                        ],
                        structuredContent: {
                            start_date,
                            end_date,
                            logged_days: days.length,
                            days_in_range: daysInRange,
                            drink_unit: alcohol,
                            locale,
                            goals: goalsPayload,
                            averages,
                            recorded_days: {
                                fiber_g: recordedDays.fiber_g,
                                sugar_g: recordedDays.sugar_g,
                                alcohol_g: alcohol
                                    ? recordedDays.alcohol_g
                                    : null,
                                caffeine_mg: recordedDays.caffeine_mg,
                            },
                            days,
                            // Multi-day range → tag each meal with its date.
                            meals: breakdown.meals,
                        },
                        _meta: {
                            ...plan.meta,
                            ...goalTargetsMeta(
                                days.map((day) => day.date),
                                schedule,
                                alcohol,
                            ),
                            [MEAL_CONTRIBUTORS_META_KEY]:
                                breakdown.contributors,
                            // Same object, beside the contributors: `meals`
                            // follows the kept rows' order exactly (the
                            // widget joins by position), and `contributors`
                            // counts over every meal in the range.
                            [ADDED_SUGAR_META_KEY]: buildAddedSugarMeta({
                                goal: goals?.daily_added_sugar_g,
                                days: Object.fromEntries(byDate),
                                meals: keptMeals,
                                contributorsOf: meals,
                                extra: addedSugarExtra(
                                    meals,
                                    rows,
                                    breakdown.kept,
                                    MEAL_BREAKDOWN_TOP_N,
                                ),
                            }),
                            // Same arrangement as added sugar: `extra` is
                            // the top meals the kept rows miss, and the
                            // contributors count over the whole window.
                            [SATURATED_FAT_META_KEY]: buildSaturatedFatMeta({
                                goal: goals?.daily_saturated_fat_g,
                                days: Object.fromEntries(byDate),
                                meals: keptMeals,
                                contributorsOf: meals,
                                extra: saturatedFatExtra(
                                    meals,
                                    rows,
                                    breakdown.kept,
                                    MEAL_BREAKDOWN_TOP_N,
                                ),
                                transExtra: transFatExtra(
                                    meals,
                                    rows,
                                    breakdown.kept,
                                    MEAL_BREAKDOWN_TOP_N,
                                ),
                            }),
                            // Same arrangement as saturated fat.
                            [SODIUM_META_KEY]: buildSodiumMeta({
                                goal: goals?.daily_sodium_mg,
                                days: Object.fromEntries(byDate),
                                meals: keptMeals,
                                contributorsOf: meals,
                                extra: sodiumExtra(
                                    meals,
                                    rows,
                                    breakdown.kept,
                                    MEAL_BREAKDOWN_TOP_N,
                                ),
                            }),
                            // The kept rows' local times, in row order.
                            [MEAL_TIMES_META_KEY]: buildMealTimesMeta(
                                keptMeals,
                                tz,
                            ),
                            ...itemsEntry,
                            // Only the days that carry activity; omitted when none.
                            ...activityMetaEntry(activityByDay),
                        },
                    };
                },
                analytics,
                { start_date, end_date },
            );
        }),
    );

    // One period at a glance: get_digest and its widget (digest.html). The
    // computation is src/digest.ts (pure, unit-tested); this adapter reads one
    server.registerTool(
        "set_nutrition_goals",
        {
            title: "Set Nutrition Goals",
            description:
                "Set the user's daily calorie and macro targets, optionally with different targets on some weekdays, and optionally a target body weight. The separate `rebalance` field manages optional weekly previews and temporary calorie reductions on specific dates, leaving the recurring targets unchanged. Pass only the fields you want to update — omitted fields keep their previous value. Pass null explicitly to clear a target. Calories, protein, carbs, fat, fiber and water are targets to REACH; total sugar, added sugar, alcohol and caffeine are limits to STAY UNDER, and progress against them is worded accordingly. Every gram target is in grams and the caffeine limit is in MILLIGRAMS. For a limit, 0 is a real value meaning 'none at all' rather than 'unset'. Targets are the user's own choice; this server does not provide medical or dietary advice.",
            annotations: {
                title: "Set Nutrition Goals",
                readOnlyHint: false,
                // Overwrites a stored record with no undo — "false" would mean
                // "only additive updates", which this is not.
                destructiveHint: true,
                idempotentHint: false,
                openWorldHint: false,
            },
            inputSchema: z.object({
                // Bounded in the schema for the same reason as log_meal, with
                // the gram ceiling set by the numeric(6,2) goal columns rather
                // than by what a plausible meal carries.
                rebalance: REBALANCE_ACTION.optional(),
                weekday_goals: z
                    .partialRecord(WEEKDAY_KEY, WEEKDAY_TARGETS.nullable())
                    .nullable()
                    .optional()
                    .describe(
                        'Targets that differ on some weekdays, by local ISO weekday (1 Monday through 7 Sunday), e.g. {"1": {"daily_carbs_g": 350}}. Absolute values in the same units as the daily fields, not offsets. Each goal overridden needs a daily default. Omitted days and goals keep their values, a null goal or a null day restores the default, and null clears every override.',
                    ),
                weekday_calories: z
                    .partialRecord(
                        WEEKDAY_KEY,
                        z
                            .number()
                            .int()
                            .positive()
                            .max(MAX_CALORIES)
                            .nullable(),
                    )
                    .nullable()
                    .optional()
                    .describe(
                        "Calories-only form of weekday_goals: absolute kcal by local ISO weekday (1 Monday through 7 Sunday). Requires a positive daily_calories default. Omitted days keep their values, a null day restores the default, and null clears all calorie overrides.",
                    ),
                daily_calories: blankStringAsAbsent(
                    z.coerce
                        .number()
                        .min(0)
                        .max(MAX_CALORIES)
                        .nullable()
                        .optional()
                        .describe(
                            "Daily calorie target (kcal). Null to clear.",
                        ),
                ),
                daily_protein_g: blankStringAsAbsent(
                    z.coerce
                        .number()
                        .min(0)
                        .max(MAX_GOAL_G)
                        .nullable()
                        .optional()
                        .describe(
                            "Daily protein target (grams). Null to clear.",
                        ),
                ),
                daily_carbs_g: blankStringAsAbsent(
                    z.coerce
                        .number()
                        .min(0)
                        .max(MAX_GOAL_G)
                        .nullable()
                        .optional()
                        .describe("Daily carbs target (grams). Null to clear."),
                ),
                daily_fat_g: blankStringAsAbsent(
                    z.coerce
                        .number()
                        .min(0)
                        .max(MAX_GOAL_G)
                        .nullable()
                        .optional()
                        .describe("Daily fat target (grams). Null to clear."),
                ),
                daily_saturated_fat_g: blankStringAsAbsent(
                    z.coerce
                        .number()
                        .min(0)
                        .max(MAX_GOAL_G)
                        .nullable()
                        .optional()
                        .describe(
                            "Daily saturated fat limit (grams), a maximum to stay under. Saturated fat is part of total fat, so it is limited separately from it. Null to clear.",
                        ),
                ),
                daily_fiber_g: blankStringAsAbsent(
                    z.coerce
                        .number()
                        .min(0)
                        .max(MAX_GOAL_G)
                        .nullable()
                        .optional()
                        .describe(
                            "Daily fiber target (grams), treated as a minimum to reach. Null to clear.",
                        ),
                ),
                daily_sugar_g: blankStringAsAbsent(
                    z.coerce
                        .number()
                        .min(0)
                        .max(MAX_GOAL_G)
                        .nullable()
                        .optional()
                        .describe(
                            "Daily TOTAL sugar limit (grams), treated as a maximum to stay under. Total sugars include sugar naturally present in fruit and milk as well as added sugar, so a total-sugar limit is reached sooner than the same number would be as an added-sugar limit; public guidance figures usually refer to added sugar, which daily_added_sugar_g limits. Null to clear.",
                        ),
                ),
                daily_added_sugar_g: blankStringAsAbsent(
                    z.coerce
                        .number()
                        .min(0)
                        .max(MAX_GOAL_G)
                        .nullable()
                        .optional()
                        .describe(
                            "Daily added-sugar limit (grams), a maximum to stay under. Counts only added sugars, not sugar naturally present in fruit and milk; public guidance figures for sugar usually refer to this measure. 0 means none. Null to clear.",
                        ),
                ),
                daily_alcohol_g: blankStringAsAbsent(
                    z.coerce
                        .number()
                        .min(0)
                        .max(MAX_GOAL_G)
                        .nullable()
                        .optional()
                        .describe(
                            "Daily alcohol limit in grams of pure ethanol, treated as a maximum to stay under. One US standard drink is 14 g, one UK unit is 7.9 g. Null to clear.",
                        ),
                ),
                daily_caffeine_mg: blankStringAsAbsent(
                    z.coerce
                        .number()
                        .min(0)
                        .max(MAX_GOAL_MG)
                        .nullable()
                        .optional()
                        .describe(
                            "Daily caffeine limit in MILLIGRAMS, treated as a maximum to stay under. Reference points to offer when the user has no figure in mind: the EFSA and FDA ceiling for healthy adults is 400 mg/day and 200 mg in pregnancy, and a 240 ml brewed coffee is about 95 mg — so 400 mg is roughly four cups. 0 is a real limit meaning none at all, not 'unset'. Null to clear.",
                        ),
                ),
                daily_sodium_mg: blankStringAsAbsent(
                    z.coerce
                        .number()
                        .min(0)
                        .max(MAX_GOAL_MG)
                        .nullable()
                        .optional()
                        .describe(
                            "Daily sodium limit in MILLIGRAMS (sodium, not salt), a maximum to stay under. For reference, the WHO figure for adults is under 2000 mg/day and the US Dietary Guidelines figure is under 2300 mg/day. 0 is a real limit, not 'unset'. Null to clear.",
                        ),
                ),
                daily_water_ml: blankStringAsAbsent(
                    z.coerce
                        .number()
                        .min(0)
                        .max(MAX_WATER_ML)
                        .nullable()
                        .optional()
                        .describe(
                            "Daily water target (milliliters). Null to clear.",
                        ),
                ),
                target_weight: blankStringAsAbsent(
                    z.coerce
                        .number()
                        .positive()
                        .nullable()
                        .optional()
                        .describe(
                            "Target body weight in `unit` (defaults to the user's preferred weight unit). Null to clear.",
                        ),
                ),
                unit: z
                    .enum(["kg", "lb"])
                    .optional()
                    .describe(
                        "Unit for target_weight. Defaults to the user's preferred weight unit.",
                    ),
            }),
        },
        async (args) => {
            return withAnalytics(
                "set_nutrition_goals",
                async () => {
                    const [existing, preferredUnit] = await Promise.all([
                        getNutritionGoals(userId),
                        getPreferredWeightUnit(userId),
                    ]);
                    if (args.rebalance) {
                        if (
                            Object.entries(args).some(
                                ([key, value]) =>
                                    key !== "rebalance" && value !== undefined,
                            )
                        )
                            throw new ToolError(
                                "Calorie plans are separate from recurring goal edits. Nothing was saved.",
                                { category: "calorie_plan_refused" },
                            );
                        return writeRebalance(userId, existing, args.rebalance);
                    }
                    const target_weight_g = await targetWeightGrams(
                        userId,
                        args.target_weight,
                        args.unit,
                        existing,
                    );
                    const displayUnit = args.unit ?? preferredUnit ?? "kg";
                    const { schedule, conflicts } = mergeWeekdayGoals(
                        existing?.weekday_goals,
                        args.weekday_goals &&
                            Object.fromEntries(
                                Object.entries(args.weekday_goals).map(
                                    ([day, targets]) => [
                                        day,
                                        targets && roundTargets(targets),
                                    ],
                                ),
                            ),
                        args.weekday_calories,
                    );
                    if (conflicts.length)
                        throw new ToolError(
                            `weekday_goals and weekday_calories give different calories for weekday ${conflicts.join(", ")}. Nothing was saved.`,
                        );
                    const merged = {
                        weekday_goals: schedule,
                        ...mergeDailyGoals(args, existing),
                        target_weight_g,
                    };
                    const missing = columnsWithoutDefault(schedule, merged);
                    if (missing.length)
                        throw new ToolError(
                            `Weekday targets require a daily default for the same goal, and there is none for ${missing.join(", ")}. Setting a goal to null under its weekday in weekday_goals clears that override. Nothing was saved.`,
                        );
                    const goals = await upsertNutritionGoals(userId, merged);
                    // An alcohol target set by someone who has alcohol tracking
                    // off is saved but invisible everywhere else, so say so here
                    // rather than let the goal silently vanish from the list.
                    const alcoholNote = alcoholHiddenNote(
                        args.daily_alcohol_g != null ||
                            Object.values(args.weekday_goals ?? {}).some(
                                (day) => day?.daily_alcohol_g != null,
                            ),
                        alcohol,
                        "Alcohol target saved",
                    );
                    return {
                        content: [
                            {
                                type: "text",
                                text: `Goals updated.\n\n${formatGoals(goals, displayUnit, alcohol)}${alcoholNote}`,
                            },
                        ],
                    };
                },
                analytics,
            );
        },
    );

    server.registerTool(
        "get_nutrition_goals",
        {
            title: "Get Nutrition Goals",
            description:
                "Get the user's current daily calorie and macro targets, plus any temporary calorie reductions active from today on.",
            annotations: {
                title: "Get Nutrition Goals",
                readOnlyHint: true,
                destructiveHint: false,
                idempotentHint: true,
                openWorldHint: false,
            },
        },
        async () => {
            return withAnalytics(
                "get_nutrition_goals",
                async () => {
                    const [goals, unit] = await Promise.all([
                        getNutritionGoals(userId),
                        getPreferredWeightUnit(userId),
                    ]);
                    return {
                        content: [
                            {
                                type: "text",
                                text:
                                    formatGoals(goals, unit ?? "kg", alcohol) +
                                    (goals?.rebalance
                                        ? formatRebalanceGoals(
                                              goals,
                                              await getUserTimezone(userId),
                                          )
                                        : ""),
                            },
                        ],
                    };
                },
                analytics,
            );
        },
    );

    server.registerTool(
        "get_goal_progress",
        {
            title: "Get Goal Progress",
            description:
                "Get progress against daily nutrition goals for a specific date (defaults to today). Renders a goal-status view (which goals are over, near the limit, still to go or on track, with per-meal sources and the latest weight) in clients that support MCP Apps UI, and returns the same data as text elsewhere. Figures are estimates, not medical or dietary advice.",
            annotations: {
                title: "Get Goal Progress",
                readOnlyHint: true,
                destructiveHint: false,
                idempotentHint: true,
                openWorldHint: false,
            },
            inputSchema: z.object({
                date: z
                    .string()
                    .optional()
                    .describe("Date in YYYY-MM-DD format. Defaults to today."),
            }),
            outputSchema: z.object({
                date: z.string(),
                meal_count: z.number(),
                water_entries: z.number(),
                drink_unit: DRINK_UNIT_FIELD,
                // The widget's UI language — see the identical field on
                // get_nutrition_summary's outputSchema for why this is
                // z.string() and resolved server-side via getUserLocale.
                locale: z.string(),
                goals: GOALS_ITEM.nullable(),
                totals: TOTALS_ITEM,
                weight: z
                    .object({
                        current: z.number().nullable(),
                        target: z.number().nullable(),
                        unit: z.string(),
                        logged_on: z.string().nullable(),
                    })
                    .nullable(),
                meals: z.array(MEAL_BREAKDOWN_ITEM),
            }),
            // Link the tool to its progress UI (MCP Apps).
            ...uiMeta(GOAL_PROGRESS_WIDGET_URI),
        },
        withWidgetPrefs(async ({ date }) => {
            return withAnalytics(
                "get_goal_progress",
                async () => {
                    if (date !== undefined) assertCalendarDate("date", date);
                    const profile = await getProfile(userId);
                    const tz = timezoneFromProfile(profile) ?? "UTC";
                    const targetDate = date ?? todayInTz(tz);
                    const [
                        meals,
                        water,
                        activity,
                        currentGoals,
                        latestWeight,
                        goalHistory,
                    ] = await Promise.all([
                        getMealsByDate(userId, targetDate, tz),
                        getWaterByDate(userId, targetDate, tz),
                        getActivityInRange(
                            userId,
                            targetDate,
                            targetDate,
                            tz,
                        ).then((rows) => countedActivity(rows, tz)),
                        getNutritionGoals(userId),
                        getLatestWeight(userId),
                        pastDayGoalHistory(userId, targetDate, tz),
                    ]);
                    // The goal in effect on targetDate (today: the current row).
                    const goals = goalsForDate(
                        userId,
                        targetDate,
                        tz,
                        currentGoals,
                        goalHistory,
                    );
                    const unit =
                        preferredWeightUnitFromProfile(profile) ?? "kg";
                    const locale = localeFromProfile(profile) ?? "en";
                    const totals = sumMeals(meals);
                    totals.water_ml = sumWater(water);
                    const present = nutrientPresence(meals);
                    const header = `Progress for ${targetDate} (${meals.length} meal${meals.length === 1 ? "" : "s"}, ${water.length} water entr${water.length === 1 ? "y" : "ies"})`;
                    const body = formatProgress(
                        totals,
                        goals,
                        alcohol,
                        present,
                    );
                    // One line for the day's activity, beside intake and the
                    // goal; absent when the day has none.
                    const activityLine = activityText(
                        activity.length > 0 ? sumActivity(activity) : undefined,
                        meals.length > 0 ? totals.calories : null,
                        goals,
                    );

                    // Weight is a standing metric (latest overall), not per-date.
                    const targetWeightG = goals?.target_weight_g ?? null;
                    const weightLine = weightText(
                        latestWeight,
                        targetWeightG,
                        unit,
                        tz,
                    );

                    const footer = goals
                        ? ""
                        : "\n\n(Tip: set daily targets with set_nutrition_goals to see progress percentages.)";

                    // Payload for the goal-progress widget (MCP Apps). Mirrors
                    // the text above: per-macro intake vs goal for the day, plus
                    // the standing weight metric converted to display units.
                    const goalsPayload = goalsPayloadOf(goals, alcohol);
                    const totalsPayload = totalsPayloadOf(
                        totals,
                        alcohol,
                        present.caffeine_mg,
                    );
                    const weightPayload = weightPayloadOf(
                        latestWeight,
                        targetWeightG,
                        unit,
                        tz,
                    );

                    // Independent reads, so in parallel. Today's items are
                    // read once and shared: both entries await this promise
                    // (so a rejection is always handled), and each drops only
                    // its own part when it fails.
                    const todayItems: Promise<Map<string, MealItemValues[]>> =
                        meals.length
                            ? getMealItems(
                                  userId,
                                  meals.map((m) => m.id),
                              )
                            : Promise.resolve(new Map());
                    const [itemsEntry, dayEntry] = await Promise.all([
                        mealItemsMetaEntry(userId, meals, alcohol, todayItems),
                        goalDayMetaEntry(
                            userId,
                            targetDate,
                            tz,
                            meals,
                            water,
                            targetDate === todayInTz(tz),
                            todayItems,
                        ),
                    ]);

                    return {
                        content: [
                            {
                                type: "text",
                                text: `${header}\n${body}${activityLine}${weightLine}${footer}`,
                            },
                        ],
                        structuredContent: {
                            date: targetDate,
                            drink_unit: alcohol,
                            locale,
                            meal_count: meals.length,
                            water_entries: water.length,
                            goals: goalsPayload,
                            totals: totalsPayload,
                            weight: weightPayload,
                            // Single day → label rows by meal type in the widget.
                            meals: mealBreakdown(meals, null, alcohol),
                        },
                        // Rows and meta.meals share one list and one order;
                        // the widget joins them by position.
                        _meta: {
                            [ADDED_SUGAR_META_KEY]: buildAddedSugarMeta({
                                goal: goals?.daily_added_sugar_g,
                                days: { [targetDate]: meals },
                                meals,
                            }),
                            [SATURATED_FAT_META_KEY]: buildSaturatedFatMeta({
                                goal: goals?.daily_saturated_fat_g,
                                days: { [targetDate]: meals },
                                meals,
                            }),
                            [SODIUM_META_KEY]: buildSodiumMeta({
                                goal: goals?.daily_sodium_mg,
                                days: { [targetDate]: meals },
                                meals,
                            }),
                            ...itemsEntry,
                            ...dayEntry,
                            // The day's burned and credited kcal, so the card's
                            // calories left matches the activity line (#270).
                            ...activityMetaEntry(activityByDate(activity, tz)),
                        },
                    };
                },
                analytics,
                { date: date ?? "today" },
            );
        }),
    );
}
