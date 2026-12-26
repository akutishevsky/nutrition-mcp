import { applyWeekday } from "../goals-history.js";
import { ToolError, toolErrorWithUserText } from "../errors.js";
import type { MealItemValues } from "../meal-items.js";
import { oneLine, quoted } from "../partner-text.js";
import { userLabelsAsEstimates } from "../provenance.js";
import {
    getPartner,
    type NutritionGoals,
    type Partner,
    type PartnerGoals,
    type PartnerPlannedMeal,
    type PartnerTimezone,
    type PlannedMeal,
    type PlannedMealWithItems,
    type SHARED_GOAL_COLUMNS,
} from "../supabase.js";
import {
    dateInTz,
    formatLocalDateTime,
    LOGGED_AT_FIX,
    loggedAtFailureReason,
    parseLoggedAt,
    shiftLocalDate,
    todayInTz,
} from "../tz.js";
import { PARTNER_META_KEY } from "../widgets.js";
import { PARTNER_PAGE_URL, PLAN_AHEAD_MAX_DAYS } from "./constants.js";
import { hasActiveTarget } from "./formatters.js";

export {
    isPartnerText,
    oneLine,
    quoted,
    quotedItems,
    quotedUnit,
    shownItems,
} from "../partner-text.js";

// What the planned-meal tools and get_profile share about the meal-planning
// partner. Two rules run through all of it: text the partner may have written
// is one quoted line, so it reads as data; and the partner's timezone never
// reaches the caller, so errors and headers speak of "their own clock".

/** Text as it goes onto the partner's plan: one line, without the leading
 *  = + - @ a spreadsheet would read as a formula. Taken off here and not only
 *  in the export, because a confirmed plan becomes an ordinary meal and
 *  meals.csv writes those exactly as they are. */
export function partnerPlanText(text: string): string {
    return oneLine(text).replace(LEADING_FORMULA, "");
}

// With the joiners and emoji selectors oneLine keeps: at the start they join
// nothing, and would hide the sign behind them.
// eslint-disable-next-line no-misleading-character-class -- lone joiners are the target
const LEADING_FORMULA = /^[=+\-@\s\u200C\u200D\uFE0E\uFE0F]+/;

/** Items as they go onto the partner's plan. "user" labels become estimates:
 *  on the partner's log they would say the partner gave the figures. */
export function partnerPlanItems(items: MealItemValues[]): MealItemValues[] {
    return items.map((i) => {
        const name = partnerPlanText(i.name);
        if (name === "")
            throw new ToolError(
                "An ingredient on a partner's plan needs a name with more in it than = + - @ signs. Nothing was planned.",
                { category: "meal_items_invalid" },
            );
        return {
            ...i,
            name,
            unit: i.unit === null ? null : partnerPlanText(i.unit) || null,
            nutrient_sources: userLabelsAsEstimates(i.nutrient_sources),
        };
    });
}

export function noPartnerError(): ToolError {
    return new ToolError(
        `No meal-planning partner is connected to this account. Two people pair up on the web at ${PARTNER_PAGE_URL}: one creates an invite link and the other accepts it.`,
    );
}

export async function requirePartner(userId: string): Promise<Partner> {
    const partner = await getPartner(userId);
    if (!partner) throw noPartnerError();
    return partner;
}

/**
 * plan_meal's planned_for on the partner's plan. It is a wall-clock time: 19:00
 * is 19:00 on the partner's own clock. A value with a UTC offset names an
 * instant instead, so it is first read off the caller's clock (or, with no
 * timezone saved, taken as written); placing the instant itself would put a
 * 19:00 dinner at 03:00 and tell the caller the partner's offset.
 */
export function resolvePartnerPlannedFor(
    raw: string,
    ownTz: string | null,
    partnerZone: PartnerTimezone,
    name: string,
): string {
    const partnerTz = partnerZone.tz;
    let parsed = parseLoggedAt(raw, partnerTz);
    if (parsed.ok && parsed.value.localDate === null)
        parsed = parseLoggedAt(
            ownTz
                ? formatLocalDateTime(parsed.value.instant, ownTz).slice(0, 16)
                : raw.trim().slice(0, 16),
            partnerTz,
        );
    if (!parsed.ok) {
        const why =
            parsed.reason === "local_date_absent_in_zone"
                ? "that date does not exist on the partner's calendar"
                : loggedAtFailureReason(parsed.reason, "");
        throw new ToolError(
            `planned_for is invalid (${JSON.stringify(raw)}): ${why}. ${LOGGED_AT_FIX}`,
        );
    }
    const date = dateInTz(parsed.value.instant, partnerTz);
    const today = todayInTz(partnerTz);
    const last = shiftLocalDate(today, PLAN_AHEAD_MAX_DAYS);
    if (date < today || date > last)
        throw toolErrorWithUserText(
            `planned_for falls on ${date}, and a meal can be planned for ${quoted(name)} from today on their calendar (${today}) to ${last}.${partnerZone.saved ? "" : " The partner has no timezone saved, so times are placed on UTC."} Nothing was planned.`,
            "planned_for is outside the partner's planning window",
        );
    return parsed.value.instant.toISOString();
}

/** A partner's plan in the shape the own-plan code reads. Its id is kept only
 *  when the caller added it, since no other id is of any use to them. Notes
 *  are not in PartnerPlannedMeal at all. */
export function partnerPlanAsPlanned(
    p: PartnerPlannedMeal,
): PlannedMealWithItems {
    return {
        id: p.added_by_me ? p.id : "",
        user_id: "",
        planned_for: p.planned_for,
        meal_type: p.meal_type,
        description: p.description,
        calories: p.calories,
        protein_g: p.protein_g,
        carbs_g: p.carbs_g,
        fat_g: p.fat_g,
        saturated_fat_g: p.saturated_fat_g,
        trans_fat_g: p.trans_fat_g,
        fiber_g: p.fiber_g,
        sugar_g: p.sugar_g,
        added_sugar_g: p.added_sugar_g,
        alcohol_g: p.alcohol_g,
        caffeine_mg: p.caffeine_mg,
        sodium_mg: p.sodium_mg,
        notes: null,
        saved_meal_id: null,
        planned_by: null,
        added_by_partner: false,
        partner_text: false,
        created_at: "",
        updated_at: "",
        items: p.items,
    };
}

/** The shared goals as a goals row: the four on it, every other one unset. */
export function partnerGoalsOn(
    goals: PartnerGoals | null,
    date: string,
): NutritionGoals | null {
    if (!goals) return null;
    const on = applyWeekday(goals, date);
    return {
        user_id: "",
        daily_calories: on.daily_calories,
        weekday_goals: null,
        daily_protein_g: on.daily_protein_g,
        daily_carbs_g: on.daily_carbs_g,
        daily_fat_g: on.daily_fat_g,
        daily_fiber_g: null,
        daily_sugar_g: null,
        daily_added_sugar_g: null,
        daily_saturated_fat_g: null,
        daily_sodium_mg: null,
        daily_alcohol_g: null,
        daily_caffeine_mg: null,
        daily_water_ml: null,
        target_weight_g: null,
        updated_at: "",
    };
}

const WEEKDAYS = [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
];

/** The goals line of a partner view. Always all four, set or not. */
export function partnerGoalsLine(
    name: string,
    goals: PartnerGoals | null,
): string {
    const show = (v: number | null | undefined, unit: string) =>
        hasActiveTarget(v ?? null) ? `${v}${unit}` : "not set";
    const line = (
        label: string,
        column: (typeof SHARED_GOAL_COLUMNS)[number],
        unit: string,
    ) => {
        const weekdays = Object.entries(goals?.weekday_goals ?? {}).flatMap(
            ([day, on]) =>
                on[column] === undefined
                    ? []
                    : [`${WEEKDAYS[Number(day) - 1]} ${on[column]}${unit}`],
        );
        return `${label} ${show(goals?.[column], unit)}${weekdays.length ? ` (${weekdays.join(", ")})` : ""}`;
    };
    return `Daily goals ${quoted(name)} shares: ${line("calories", "daily_calories", " kcal")}, ${line("protein", "daily_protein_g", " g")}, ${line("carbs", "daily_carbs_g", " g")}, ${line("fat", "daily_fat_g", " g")}.`;
}

/** PARTNER_META_KEY's payload (src/widgets.ts). `added` holds the ids of the
 *  plans the other person put there: the caller's on the partner's plan, the
 *  partner's on the caller's own, where name is "" when the current partner
 *  added none. The caller's own plan always carries it: without it a card
 *  cannot tell whose plan it has. */
export type PartnerMeta =
    | { v: 1; view: "own"; name: string; added: string[] }
    | {
          v: 1;
          view: "partner";
          name: string;
          added: string[];
          goals: {
              daily_protein_g: number | null;
              daily_carbs_g: number | null;
              daily_fat_g: number | null;
          };
      };

export function partnerMetaEntry(
    meta: PartnerMeta,
): Record<string, PartnerMeta> {
    return { [PARTNER_META_KEY]: meta };
}

/** Who to name for the plans on the user's own plan that a partner added, or
 *  null when none was. "" when that partner is a former one (planned_by is
 *  cleared, added_by_partner stays), or when the name could not be read: it is
 *  a label, and confirm_planned_meal asks after the meal is already logged, so
 *  a failed read must not report the write as failed. */
export async function partnerWhoAdded(
    userId: string,
    plans: ReadonlyArray<Pick<PlannedMeal, "planned_by" | "added_by_partner">>,
): Promise<string | null> {
    if (!plans.some((p) => p.added_by_partner)) return null;
    const by = plans.find((p) => p.planned_by !== null)?.planned_by;
    if (!by) return "";
    const partner = await getPartner(userId).catch(() => null);
    return partner?.partnerId === by ? partner.name : "";
}

/** "added by …" for one of those plans. */
export function addedByText(name: string): string {
    return name
        ? `added by the user's meal-planning partner ${quoted(name)}`
        : "added by a meal-planning partner";
}
