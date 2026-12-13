import { dateInTz } from "./tz.js";

/**
 * Goals history: one row per change to a user's nutrition goals, so a past
 * period can be compared with the goal that was in effect at the time rather
 * than today's. Pure — no Supabase; `getNutritionGoalsHistory` in
 * `supabase.ts` reads the rows (merged with the current goals row by
 * `withCurrentGoals`) and `upsertNutritionGoals` writes them.
 */

/** The thirteen goal columns, shared by `nutrition_goals` and its history. */
export const GOAL_COLUMNS = [
    "daily_calories",
    "daily_protein_g",
    "daily_carbs_g",
    "daily_fat_g",
    "daily_saturated_fat_g",
    "daily_fiber_g",
    "daily_sugar_g",
    "daily_added_sugar_g",
    "daily_alcohol_g",
    "daily_caffeine_mg",
    "daily_sodium_mg",
    "daily_water_ml",
    "target_weight_g",
] as const;

export type GoalColumn = (typeof GOAL_COLUMNS)[number];

export type WeekdayCalories = Record<string, number>;

export interface CalorieGoals {
    daily_calories: number | null;
    weekday_calories?: WeekdayCalories | null;
}

export function caloriesOnDate(
    goals: CalorieGoals | null | undefined,
    date: string,
): number | null {
    if (!goals?.weekday_calories) return goals?.daily_calories ?? null;
    const weekday = new Date(date + "T00:00:00Z").getUTCDay() || 7;
    return goals.weekday_calories[weekday] ?? goals.daily_calories;
}

export type CalorieTarget = (date: string) => number | null;

export function calorieTargetResolver(
    current: CalorieGoals | null | undefined,
    history: readonly NutritionGoalsHistoryRow[],
    today: string,
    tz: string,
): CalorieTarget {
    const lookup = goalsOnDateResolver(history, tz);
    return (date) => {
        if (date < today || current === undefined) {
            const row = lookup(date);
            if (row) return row.goals.daily_calories;
        }
        return caloriesOnDate(current, date);
    };
}

export function withCredit(target: number | null, credit = 0): number | null {
    const kcal = Number(target);
    return Number.isFinite(kcal) && kcal > 0 ? kcal + credit : null;
}

export function averageTarget(
    dates: readonly string[],
    target: CalorieTarget,
): number | null {
    if (!dates.length) return null;
    let total = 0;
    for (const date of dates) {
        const value = target(date);
        if (value == null || value <= 0) return null;
        total += value;
    }
    return total / dates.length;
}

export type GoalValues = CalorieGoals &
    Record<
        Exclude<GoalColumn, "daily_saturated_fat_g" | "daily_sodium_mg">,
        number | null
    > &
    Partial<Record<"daily_saturated_fat_g" | "daily_sodium_mg", number | null>>;

export interface NutritionGoalsHistoryRow extends GoalValues {
    /** ISO instant the values took effect. */
    effective_at: string;
}

export interface GoalsOnDate {
    goals: GoalValues;
    /** The date predates every history row, so the earliest recorded goal is
     * assumed: what was in effect before it is unknown. */
    assumed: boolean;
}

/**
 * The goals in effect on a local date: the latest row whose
 * `dateInTz(effective_at, tz) <= date`, so a change made during a day applies
 * to that whole day. Before the first row, the earliest row with
 * `assumed: true`. No history at all is `null` — no targets.
 *
 * `history` must be ordered by `effective_at` ascending, as
 * `getNutritionGoalsHistory` returns it.
 */
export function goalsOnDate(
    history: readonly NutritionGoalsHistoryRow[],
    date: string,
    tz: string,
): GoalsOnDate | null {
    return goalsOnDateResolver(history, tz)(date);
}

/**
 * `goalsOnDate` for many dates against one history: every row's local date is
 * computed once, and a pointer walks the rows as the dates rise, so asking for
 * each day of a year costs O(days + history) rather than O(days × history).
 * Each answer equals `goalsOnDate(history, date, tz)` for any order of dates
 * (a date earlier than the previous one restarts the walk).
 *
 * `goalsOnDate` stops at the first row dated after `date`, so the row it finds
 * is the last of the longest prefix whose rows are all on or before `date`. A
 * prefix's latest local date is non-decreasing (unlike a row's own local date,
 * which a zone's offset change can step back by a day), so the pointer only
 * moves forward.
 */
export function goalsOnDateResolver(
    history: readonly NutritionGoalsHistoryRow[],
    tz: string,
): (date: string) => GoalsOnDate | null {
    if (history.length === 0) return () => null;
    // prefixMax[i]: the latest local date among rows 0..i.
    const prefixMax: string[] = [];
    let max = "";
    for (const row of history) {
        const d = dateInTz(row.effective_at, tz);
        if (d > max) max = d;
        prefixMax.push(max);
    }
    const picked = new Map<number, GoalValues>();
    const goalsAt = (i: number): GoalValues => {
        let g = picked.get(i);
        if (!g) {
            g = pickGoals(history[i]!);
            picked.set(i, g);
        }
        return g;
    };
    // found: index of the row in effect, -1 before the first row.
    let found = -1;
    let last = "";
    return (date) => {
        if (date < last) found = -1;
        last = date;
        while (found + 1 < history.length && prefixMax[found + 1]! <= date)
            found++;
        const goals = goalsAt(Math.max(0, found));
        return {
            goals: { ...goals, daily_calories: caloriesOnDate(goals, date) },
            assumed: found < 0,
        };
    };
}

/** The goal columns of a row, with numeric strings (PostgREST returns
 * `numeric` columns as numbers, but be strict) coerced and anything else null. */
export function pickGoals(
    row: Partial<Record<GoalColumn | "weekday_calories", unknown>>,
): GoalValues {
    const out = {} as GoalValues;
    for (const col of GOAL_COLUMNS) {
        const v = row[col];
        const n = typeof v === "string" ? Number(v) : v;
        out[col] = typeof n === "number" && Number.isFinite(n) ? n : null;
    }
    if (row.weekday_calories != null)
        out.weekday_calories = row.weekday_calories as WeekdayCalories;
    return out;
}

/** Whether two goal sets hold the same values, column by column. */
export function sameGoals(a: GoalValues, b: GoalValues): boolean {
    for (let day = 1; day <= 7; day++) {
        if (a.weekday_calories?.[day] !== b.weekday_calories?.[day])
            return false;
    }
    return GOAL_COLUMNS.every((c) => a[c] === b[c]);
}

/**
 * History as the read side should see it: `history` (ascending, as stored)
 * plus, when the current `nutrition_goals` row holds a change history does
 * not, that change as one more entry at the row's `updated_at`.
 *
 * Why: the table is created and seeded by its migration before the code that
 * writes it is deployed, so a goal saved by the old code in between (a first
 * goal, or a change) is in `nutrition_goals` but not here until the user's
 * next save backfills it (`recordGoalsHistory`, src/supabase.ts). Without this
 * merge, reads in the meantime would show no targets, or the stale ones.
 *
 * The rule mirrors `recordGoalsHistory`'s backfill exactly, so a read shows
 * the history the next save will write and nothing it won't:
 * - no current row: history unchanged.
 * - empty history: the current row is the one entry.
 * - `updated_at` newer than the latest `effective_at` and values differ:
 *   appended. The next save records the same values at the same instant, after
 *   which `updated_at` equals the latest `effective_at` (or a later save has
 *   moved both on), so the entry is never shown twice.
 * - values equal (whatever the times): nothing — `updated_at` is bumped by
 *   every save, so a newer one with the same values is a no-op save, not a
 *   change.
 * - values differ but `updated_at` is not newer: nothing. After the deploy
 *   every save stamps `updated_at` and the history row's `effective_at` from
 *   one process clock, in that order, so this only arises when two saves race
 *   (the earlier-stamped upsert lands last). History's latest row is then the
 *   newer stamp; appending would break the ascending order, and splicing an
 *   older entry in would show a change the write path never records. Keeping
 *   history as is matches what the next save leaves behind.
 * - an unparseable `updated_at`: nothing, as the write path does.
 */
export function withCurrentGoals(
    history: readonly NutritionGoalsHistoryRow[],
    current:
        | (Partial<Record<GoalColumn | "weekday_calories", unknown>> & {
              updated_at: string;
          })
        | null,
): NutritionGoalsHistoryRow[] {
    const rows = [...history];
    if (!current) return rows;
    const at = Date.parse(current.updated_at);
    if (!Number.isFinite(at)) return rows;
    const goals = pickGoals(current);
    const latest = rows[rows.length - 1];
    if (latest) {
        if (sameGoals(pickGoals(latest), goals)) return rows;
        if (!(at > Date.parse(latest.effective_at))) return rows;
    }
    rows.push({ effective_at: new Date(at).toISOString(), ...goals });
    return rows;
}
