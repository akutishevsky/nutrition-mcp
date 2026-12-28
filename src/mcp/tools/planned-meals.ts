import { z } from "zod";
import { withAnalytics } from "../../analytics.js";
import { ToolError, toolErrorWithUserText } from "../../errors.js";
import {
    MEAL_LISTING_MAX_CHARS,
    formatMealCompact,
    formatMealFull,
    type AlcoholDisplay,
} from "../../meal-listing.js";
import { goalSchedule } from "../../goals-history.js";
import { MEAL_TYPES, isMealType } from "../../meal-types.js";
import { lineDescription } from "../../partner-text.js";
import { userLabelsAsEstimates } from "../../provenance.js";
import {
    confirmPlannedMeal,
    countPlannedMeals,
    createPartnerPlannedMeals,
    createPlannedMeal,
    deletePartnerPlannedMeal,
    deletePlannedMeal,
    getMealsInRange,
    getNutritionGoals,
    getPartner,
    getPartnerMealPlan,
    getPartnerTimezone,
    getPlannedMeal,
    getProfile,
    getUserLocale,
    getPlannedMealsInRange,
    getUserTimezone,
    isUuid,
    NoPartnerError,
    PartnerPlannedMealLimitError,
    PlannedMealLimitError,
    summarizePlannedMealsBefore,
    timezoneFromProfile,
    updatePlannedMeal,
    type Meal,
    type NutritionGoals,
    type Partner,
    type PlannedMeal,
    type PlannedMealDraft,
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
    MAX_SAVED_MEAL_DESCRIPTION_CHARS,
    MAX_SODIUM_MG,
    MEALS_RANGE_MAX_DAYS,
    MEAL_LOGGED_WIDGET_URI,
    MEAL_PLAN_DEFAULT_DAYS,
    MEAL_PLAN_WIDGET_URI,
    PARTNER_PAGE_URL,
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
    assertCalendarDate,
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
    PLAN_MEAL_ITEMS_DESCRIPTION,
    MEAL_ITEM_INPUT,
    MEAL_PLAN_OUTPUT_SCHEMA,
    MEAL_PROGRESS_OUTPUT_SCHEMA,
    SERVINGS_INPUT,
    USER_STATED_INPUT,
} from "../schemas.js";
import {
    addedByText,
    isPartnerText,
    noPartnerError,
    oneLine,
    partnerGoalsLine,
    partnerGoalsOn,
    partnerMetaEntry,
    partnerPlanAsPlanned,
    partnerPlanItems,
    partnerPlanText,
    partnerWhoAdded,
    quoted,
    quotedUnit,
    requirePartner,
    resolvePartnerPlannedFor,
} from "../partner.js";
import {
    readGoalSchedule,
    goalTargetsMeta,
    nutrientPresence,
    sumMeals,
    type DailyTotals,
} from "../totals.js";

const MEAL_TYPE_DESCRIPTION =
    "The meal's place in the user's own day, as the user names it: breakfast, second_breakfast (a mid-morning meal), lunch, afternoon_snack, dinner (the main evening meal), supper (a later, lighter meal after dinner, including late-night eating), pre_workout, post_workout, or snack. The same clock time is a different meal in different cultures.";

const PLANNED_FOR_DESCRIPTION = `When the meal is planned for, from today to ${PLAN_AHEAD_MAX_DAYS} days ahead. ${LOGGED_AT_FORMS_PLAIN}`;

const PLAN_ID_LABEL = "planned meal id";

// Only when there is none: a saved one is never named (src/mcp/partner.ts).
const NO_PARTNER_TZ_TIME =
    "UTC time, because the partner has no timezone saved";
const NO_PARTNER_TZ_DATES =
    "The partner has no timezone saved, so dates and times are placed on UTC.";

const NOT_COUNTED =
    "A planned meal is in no total, goal, trend or meal listing until confirm_planned_meal logs it as eaten.";

/** plan_meal's refusal at the cap, from its own count or from the rpc's
 *  (insert_planned_meal counts under a per-user lock, so concurrent calls
 *  that both passed the first count still stop at the cap). Plans from past
 *  days still count, and get_meal_plan starts at today, so the refusal says
 *  how many lie before today and from which date they show up. */
async function planLimitError(
    userId: string,
    outcome = "",
): Promise<ToolError> {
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
        `This account already holds ${MAX_PLANNED_MEALS_PER_USER} planned meals, the most it can keep.${where} delete_planned_meal removes one, and confirm_planned_meal turns one into a logged meal.${outcome}`,
        { category: "meal_items_invalid" },
    );
}

/** The totals and readers that take meals take a planned meal as the meal it
 *  would be if eaten at its planned time. */
function asMeal(planned: PlannedMeal): Meal {
    return {
        ...planned,
        // On a meal the mark says whose text it is, which a plan splits in two.
        added_by_partner: isPartnerText(planned),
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
 *  planDay prints, as numbers. In the partner's view `logged` is empty because
 *  logged meals are not shared (PARTNER_META_KEY says so to the widget). */
function planDayPayload(
    date: string,
    planned: PlannedMealWithItems[],
    logged: Meal[],
    goals: NutritionGoals | null,
    alcohol: AlcoholDisplay,
    tz: string,
    partnerView = false,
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
                description: lineDescription(m),
                calories: Math.round(m.calories ?? 0),
            })),
        planned: planned.map((p) => ({
            id: p.id,
            time: localClock(p.planned_for, tz),
            meal_type: p.meal_type,
            description:
                partnerView || isPartnerText(p)
                    ? oneLine(p.description)
                    : p.description,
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
    partnerName: string | null,
): string {
    const lines = planned.map((p) => {
        const line = formatMealCompact(
            asMeal(p),
            alcohol,
            tz,
            p.items.length,
            PLAN_ID_LABEL,
        );
        // The name is the current partner's; a plan from a former one has no
        // planned_by and goes without.
        return p.added_by_partner
            ? `${line} (${addedByText((p.planned_by !== null && partnerName) || "")})`
            : line;
    });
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

/** One day of the partner's plan. Their logged meals are not shared, so this
 *  projection adds up the planned ones alone. */
function partnerPlanDay(
    date: string,
    planned: PlannedMealWithItems[],
    goals: NutritionGoals | null,
    alcohol: AlcoholDisplay,
    tz: string,
): string {
    const lines = planned.map((p) => {
        const line = formatMealCompact(
            asMeal({ ...p, partner_text: true }),
            alcohol,
            tz,
            undefined,
            PLAN_ID_LABEL,
        );
        // No id is kept for a plan the user did not add, so none is printed.
        const shown = p.id
            ? `${line} (added by the user)`
            : line.slice(0, -` [${PLAN_ID_LABEL}: ]`.length);
        const items = p.items.map(
            (i) =>
                `${quoted(i.name)}${i.amount !== null ? ` ${i.amount}${i.unit ? ` ${quotedUnit(i.unit)}` : ""}` : ""}`,
        );
        return items.length
            ? `${shown}\n  ingredients: ${items.join(", ")}`
            : shown;
    });
    const meals = planned.map(asMeal);
    const projection = formatProgress(
        sumMeals(meals),
        goals,
        alcohol,
        nutrientPresence(meals),
        false,
    );
    return `## ${date} (${planned.length} planned)\n${lines.join("\n")}\nPlanned meals only:\n${projection}`;
}

/** The partner entry of the user's own plan. Always sent, empty without a
 *  partner's plan to name, so the card can tell the two views apart. */
function ownPlanMeta(planned: PlannedMeal[], partnerName: string | null) {
    return partnerMetaEntry({
        v: 1,
        view: "own",
        name: partnerName ?? "",
        added: partnerName
            ? planned.filter((p) => p.planned_by !== null).map((p) => p.id)
            : [],
    });
}

function groupByDate<T>(rows: T[], dateOf: (row: T) => string) {
    const byDate = new Map<string, T[]>();
    for (const row of rows) {
        const date = dateOf(row);
        const day = byDate.get(date);
        if (day) day.push(row);
        else byDate.set(date, [row]);
    }
    return byDate;
}

/** Whole days while they fit the listing budget; the first day always shows.
 *  `call` is how the notice names the call that lists the rest. */
function listDays(
    header: string,
    dates: string[],
    render: (date: string) => string,
    call: string,
): string {
    const days: string[] = [];
    let size = header.length;
    for (const date of dates) {
        const day = render(date);
        if (days.length > 0 && size + day.length > MEAL_LISTING_MAX_CHARS)
            break;
        days.push(day);
        size += day.length + 2;
    }
    const next = dates[days.length];
    const notice = next
        ? `\n\nThe list stops at ${dates[days.length - 1]} to stay within the response budget; ${call} start_date ${next} lists the rest.`
        : "";
    return `${header}\n\n${days.join("\n\n")}${notice}`;
}

function planRange(
    tz: string,
    startDate: string | undefined,
    endDate: string | undefined,
): { start: string; end: string } {
    const start = startDate ?? todayInTz(tz);
    // Before shiftLocalDate, which would roll a bad date over.
    assertCalendarDate("start_date", start);
    const end = endDate ?? shiftLocalDate(start, MEAL_PLAN_DEFAULT_DAYS - 1);
    assertDateRange(
        start,
        end,
        MEALS_RANGE_MAX_DAYS,
        "A longer plan is listed a month at a time.",
    );
    return { start, end };
}

/** get_meal_plan's partner view. Everything in it comes from
 *  getPartnerMealPlan, which returns only what a partner may see. */
async function partnerMealPlan(
    userId: string,
    startDate: string | undefined,
    endDate: string | undefined,
    alcohol: AlcoholDisplay,
) {
    const theirTz = (await getPartnerTimezone(userId))?.tz;
    if (theirTz === undefined) throw noPartnerError();
    // The days of a plan are its owner's, so the default starts at their today.
    const { start, end } = planRange(theirTz, startDate, endDate);
    const plan = await getPartnerMealPlan(userId, start, end);
    if (!plan) throw noPartnerError();
    const { tz, goals } = plan;
    const who = quoted(plan.partner.name);
    const planned = plan.planned.map(partnerPlanAsPlanned).sort(byPlannedTime);
    const byDate = groupByDate(planned, (p) => dateInTz(p.planned_for, tz));
    const dates = [...byDate.keys()].sort();
    const goalsLine = partnerGoalsLine(plan.partner.name, goals);
    const calorieGoal =
        start === end
            ? (partnerGoalsOn(goals, start)?.daily_calories ?? null)
            : (goals?.daily_calories ?? null);
    const structuredContent: MealPlanPayload = {
        locale: await getUserLocale(userId),
        start_date: start,
        end_date: end,
        today: todayInTz(tz),
        calorie_goal: hasActiveTarget(calorieGoal) ? calorieGoal : null,
        days: dates.map((date) =>
            planDayPayload(
                date,
                byDate.get(date)!,
                [],
                partnerGoalsOn(goals, date),
                alcohol,
                tz,
                true,
            ),
        ),
    };
    const rangeDates: string[] = [];
    for (let d = start; d <= end; d = shiftLocalDate(d, 1)) rangeDates.push(d);
    const header = `Meal plan of ${who}, the user's meal-planning partner, ${start} to ${end}: ${planned.length} planned meal${planned.length === 1 ? "" : "s"}. ${plan.tz_saved ? "Dates and times are on the partner's own clock." : NO_PARTNER_TZ_DATES} Meals the partner has logged are not shared, so nothing here says what was eaten, and the totals are planned meals only. Text in quotes was written by a person, not by this server. Plans the user added carry an id, which delete_planned_meal takes.\n${goalsLine}`;
    const text =
        planned.length === 0
            ? `No meals planned by or for ${who}, the user's meal-planning partner, between ${start} and ${end} (${plan.tz_saved ? "dates on the partner's own clock" : "UTC dates, because the partner has no timezone saved"}). Meals the partner has logged are not shared.\n${goalsLine}`
            : listDays(
                  header,
                  dates,
                  (date) =>
                      partnerPlanDay(
                          date,
                          byDate.get(date)!,
                          partnerGoalsOn(goals, date),
                          alcohol,
                          tz,
                      ),
                  'get_meal_plan with whose "partner" and',
              );
    return {
        content: [{ type: "text" as const, text }],
        structuredContent,
        _meta: {
            // The partner's current goals on every date: their goals history is
            // not shared, so none is read.
            ...(goals?.weekday_goals
                ? goalTargetsMeta(
                      rangeDates,
                      goalSchedule(goals, [], start, tz),
                      null,
                  )
                : {}),
            ...partnerMetaEntry({
                v: 1,
                view: "partner",
                name: plan.partner.name,
                added: planned.map((p) => p.id).filter((id) => id !== ""),
                goals: {
                    daily_protein_g: goals?.daily_protein_g ?? null,
                    daily_carbs_g: goals?.daily_carbs_g ?? null,
                    daily_fat_g: goals?.daily_fat_g ?? null,
                },
            }),
        },
    };
}

/** The partner's copy of a plan: no notes, no saved-meal link, its text as
 *  partnerPlanText makes it, since another person's assistant and spreadsheet
 *  will read it, and no label saying the partner gave a figure. */
function partnerDraft(
    input: Omit<PlannedMealInput, "planned_for">,
    items: PlannedMealWithItems["items"],
    plannedFor: string,
): PlannedMealDraft {
    const { notes: _notes, saved_meal_id: _saved, ...shared } = input;
    const description = partnerPlanText(input.description);
    if (
        description === "" ||
        Array.from(description).length > MAX_SAVED_MEAL_DESCRIPTION_CHARS
    )
        throw new ToolError(
            `The description of a meal on a partner's plan is 1 to ${MAX_SAVED_MEAL_DESCRIPTION_CHARS} characters. Nothing was planned.`,
            { category: "meal_items_invalid" },
        );
    return {
        meal: {
            ...shared,
            description,
            planned_for: plannedFor,
            nutrient_sources: userLabelsAsEstimates(input.nutrient_sources),
        },
        items: partnerPlanItems(items),
    };
}

/** plan_meal for the partner, or for both in one transaction. `partnerText`:
 *  the meal comes from a saved meal holding a partner's text. */
async function planWithPartner(
    userId: string,
    partner: Partner,
    planFor: "partner" | "both",
    plannedFor: string,
    input: Omit<PlannedMealInput, "planned_for">,
    items: PlannedMealWithItems["items"],
    partnerText: boolean,
    alcohol: AlcoholDisplay,
): Promise<string> {
    const who = quoted(partner.name);
    const own =
        planFor === "both" ? await resolvePlannedFor(userId, plannedFor) : null;
    const [profile, partnerZone] = await Promise.all([
        getProfile(userId),
        getPartnerTimezone(userId),
    ]);
    if (partnerZone === null) throw noPartnerError();
    const partnerTz = partnerZone.tz;
    const partnerIso = resolvePartnerPlannedFor(
        plannedFor,
        timezoneFromProfile(profile),
        partnerZone,
        partner.name,
    );
    const result = await createPartnerPlannedMeals(userId, partner.partnerId, {
        own: own && { meal: { ...input, planned_for: own.iso }, items },
        partner: partnerDraft(input, items, partnerIso),
    }).catch(async (err: unknown) => {
        if (err instanceof NoPartnerError) throw noPartnerError();
        if (err instanceof PartnerPlannedMealLimitError)
            throw toolErrorWithUserText(
                `The plan of ${who} already holds ${MAX_PLANNED_MEALS_PER_USER} planned meals, the most it can keep, so nothing was planned${own ? " for either person" : ""}.`,
                "the partner's plan is at the planned meal limit",
                "meal_items_invalid",
            );
        if (err instanceof PlannedMealLimitError)
            throw await planLimitError(
                userId,
                " Nothing was added to either plan.",
            );
        throw err;
    });
    const sections: string[] = [];
    if (own && result.own)
        sections.push(
            `Meal planned for the user (${own.tz} time) [planned meal id: ${result.own.id}]:\n${formatMealFull(asMeal(result.own), alcohol, own.tz, result.own.items)}`,
        );
    const theirs = {
        ...partnerPlanAsPlanned(result.partner),
        partner_text: partnerText,
    };
    sections.push(
        `Meal planned for ${who}, the user's meal-planning partner (${partnerZone.saved ? "time on the partner's own clock" : NO_PARTNER_TZ_TIME}) [planned meal id: ${theirs.id}]:\n${formatMealFull(asMeal(theirs), alcohol, partnerTz, theirs.items)}`,
    );
    const notes = input.notes?.trim()
        ? own
            ? " The notes are on the user's own copy only; a partner never sees notes."
            : " The notes were not kept: notes go only on the user's own plans."
        : "";
    return `${sections.join("\n\n")}\n\n${NOT_COUNTED} The partner's copy is confirmed by the partner, and delete_planned_meal takes it back while it is still planned.${notes}${alcoholHiddenNote(
        (theirs.alcohol_g ?? 0) > 0,
        alcohol,
        "Alcohol saved with this planned meal",
    )}${own?.note ?? ""}`;
}

export function registerPlannedMealsTools(ctx: ToolContext): void {
    const { server, userId, alcohol, analytics, uiMeta, withWidgetPrefs } = ctx;

    server.registerTool(
        "plan_meal",
        {
            title: "Plan Meal",
            description: `Put a meal on the calendar ahead of time, for a meal plan. ${NOT_COUNTED} A planned meal comes from a saved meal (saved_meal, by name or id, with servings, item_amounts and leave_out as log_saved_meal takes them), or is described like a log_meal entry: description, meal_type, and its totals or items. get_meal_plan lists planned meals by day with each day's projection against the goals. With plan_for the meal goes on the plan of the user's connected meal-planning partner, or on both plans at once.`,
            annotations: {
                title: "Plan Meal",
                readOnlyHint: false,
                destructiveHint: false,
                idempotentHint: false,
                openWorldHint: false,
            },
            inputSchema: z.object({
                planned_for: z.string().describe(PLANNED_FOR_DESCRIPTION),
                plan_for: z
                    .enum(["me", "partner", "both"])
                    .optional()
                    .describe(
                        `Whose plan the meal goes on: me (the user, the default), partner (the meal-planning partner connected at ${PARTNER_PAGE_URL}), or both (the same meal with the same amounts on both plans, saved together or not at all; different portions are two calls). planned_for is then the clock time for each person in their own timezone, or in UTC for a partner who has saved none. The partner sees the meal and that the user added it, never the notes, and only the partner can confirm it.`,
                    ),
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
                    .describe(PLAN_MEAL_ITEMS_DESCRIPTION),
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
                notes: z
                    .string()
                    .optional()
                    .describe(
                        "Additional notes, kept on the user's own copy only.",
                    ),
            }),
        },
        async ({
            planned_for: plannedFor,
            plan_for: planFor = "me",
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
                    const partner =
                        planFor === "me" ? null : await requirePartner(userId);
                    let input: Omit<PlannedMealInput, "planned_for">;
                    let items: PlannedMealWithItems["items"];
                    let partnerText = false;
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
                        partnerText = isPartnerText(entry.saved);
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
                    if (partner && planFor !== "me")
                        return {
                            content: [
                                {
                                    type: "text",
                                    text: await planWithPartner(
                                        userId,
                                        partner,
                                        planFor,
                                        plannedFor,
                                        input,
                                        items,
                                        partnerText,
                                        alcohol,
                                    ),
                                },
                            ],
                        };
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
            description: `List the planned meals between two dates (inclusive), grouped by day, one compact line each with the id confirm_planned_meal, update_planned_meal and delete_planned_meal take. Each day ends with its projection: the meals already logged that day and the planned ones added together, against the nutrition goals. Without dates the list covers today and the next ${MEAL_PLAN_DEFAULT_DAYS - 1} days, and a range spans at most ${MEALS_RANGE_MAX_DAYS} days. Days with nothing planned are left out. With whose "partner" it lists the planned meals of the user's connected meal-planning partner instead, with the calorie, protein, carbs and fat goals they share; there the totals are planned meals only, because logged meals are not shared.`,
            outputSchema: MEAL_PLAN_OUTPUT_SCHEMA,
            annotations: {
                title: "Get Meal Plan",
                readOnlyHint: true,
                destructiveHint: false,
                idempotentHint: true,
                openWorldHint: false,
            },
            inputSchema: z.object({
                whose: z
                    .enum(["me", "partner"])
                    .optional()
                    .describe(
                        `Whose plan to list: me (the user, the default) or partner (the meal-planning partner connected at ${PARTNER_PAGE_URL}), by the partner's own calendar days.`,
                    ),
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
        withWidgetPrefs(async ({ whose, start_date, end_date }) => {
            return withAnalytics(
                "get_meal_plan",
                async () => {
                    if (whose === "partner")
                        return partnerMealPlan(
                            userId,
                            start_date,
                            end_date,
                            alcohol,
                        );
                    const tz = await getUserTimezone(userId);
                    const { start, end } = planRange(tz, start_date, end_date);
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
                            _meta: ownPlanMeta(planned, null),
                        };
                    }
                    const logged = await getMealsInRange(
                        userId,
                        start,
                        end,
                        tz,
                    );
                    const goals = await getNutritionGoals(userId);
                    const schedule = await readGoalSchedule(
                        userId,
                        goals,
                        tz,
                        start,
                        undefined,
                        end,
                    );
                    const goalsOn = (date: string) =>
                        goals && { ...goals, ...schedule?.on(date) };

                    const plannedByDate = groupByDate(
                        [...planned].sort(byPlannedTime),
                        (p) => dateInTz(p.planned_for, tz),
                    );
                    const loggedByDate = groupByDate(logged, (m) =>
                        dateInTz(m.logged_at, tz),
                    );
                    const partnerName = await partnerWhoAdded(userId, planned);

                    const header = `Meal plan, ${start} to ${end}: ${planned.length} planned meal${planned.length === 1 ? "" : "s"}. Times are local (${tz}). ${NOT_COUNTED}${goals ? "" : " No nutrition goals are set, so each projection shows totals only."}`;
                    const dates = [...plannedByDate.keys()].sort();
                    const text = listDays(
                        header,
                        dates,
                        (date) =>
                            planDay(
                                date,
                                plannedByDate.get(date)!,
                                loggedByDate.get(date) ?? [],
                                goalsOn(date),
                                alcohol,
                                tz,
                                partnerName,
                            ),
                        "get_meal_plan with",
                    );
                    // The widget gets every planned day of the range, even
                    // those past the text's budget.
                    const calorieGoal =
                        (start === end ? goalsOn(start) : goals)
                            ?.daily_calories ?? null;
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
                                text,
                            },
                        ],
                        structuredContent,
                        _meta: {
                            ...goalTargetsMeta(dates, schedule, alcohol),
                            ...ownPlanMeta(planned, partnerName),
                        },
                    };
                },
                analytics,
                { start_date, end_date },
            );
        }),
    );

    server.registerTool(
        "confirm_planned_meal",
        {
            title: "Confirm Planned Meal",
            description:
                "Log a planned meal as eaten: it becomes an ordinary meal entry with the planned values and ingredients, and leaves the meal plan. Without logged_at the entry keeps its planned time once that time has passed, and is stamped with the current time when the plan is still ahead. A meal eaten differently from the plan can be changed afterwards with update_meal. Each confirmed plan becomes its own meal entry, even when a meal with the same description, type, values and time is already logged. It takes meals on the user's own plan, including ones a meal-planning partner added; a meal on the partner's plan is the partner's to confirm.",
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
                    const { deduplicated } = result;
                    // A match with a meal the user logged themselves carries
                    // no mark, but its text is the plan's all the same.
                    const meal = {
                        ...result.meal,
                        added_by_partner:
                            isPartnerText(result.meal) ||
                            isPartnerText(planned),
                    };
                    const addedBy = await partnerWhoAdded(userId, [planned]);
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
                                text: `${header} (${tz} time${addedBy === null ? "" : `, ${addedByText(addedBy)}`}):\n${formatMealFull(meal, alcohol, tz, deduplicated ? undefined : planned.items)}${progressSection}${alcoholHiddenNote(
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
                "Change a planned meal's time, meal type, description or notes. Only the fields passed change. Its values and ingredients stay as planned; a different meal is planned with plan_meal and the old one removed with delete_planned_meal. It takes meals on the user's own plan, not on a partner's.",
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
                    const addedBy = await partnerWhoAdded(userId, [updated]);
                    return {
                        content: [
                            {
                                type: "text",
                                text: `Planned meal updated (${tz} time${addedBy === null ? "" : `, ${addedByText(addedBy)}`}):\n${formatMealFull(asMeal(updated), alcohol, tz, updated.items)}${resolved?.note ?? ""}`,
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
                "Delete a planned meal and its ingredients from the meal plan. Logged meals are not affected. It also takes the id of a planned meal the user added to their meal-planning partner's plan, and removes it from that plan while it is still planned.",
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
                    // Not on the user's own plan: one they put on their
                    // partner's, or nothing they may delete.
                    const partner = deleted ? null : await getPartner(userId);
                    const takenBack =
                        partner && (await deletePartnerPlannedMeal(userId, id));
                    return {
                        content: [
                            {
                                type: "text",
                                text: deleted
                                    ? `Planned meal ${id} deleted.`
                                    : takenBack
                                      ? `Planned meal ${id} deleted from the plan of ${quoted(partner.name)}, the user's meal-planning partner.`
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
