import type { RebalanceState } from "./rebalance.js";
import { dateInTz, todayInTz } from "./tz.js";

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

/** The goals a weekday can override: every one but the target weight. */
export type DailyGoalColumn = Exclude<GoalColumn, "target_weight_g">;

export const DAILY_GOAL_COLUMNS = GOAL_COLUMNS.filter(
    (c): c is DailyGoalColumn => c !== "target_weight_g",
);

/** The goals that are limits to stay under, where 0 is a real value ("none at
 * all"). The rest are targets to reach, where 0 means no target. */
const LIMIT_COLUMNS: ReadonlySet<GoalColumn> = new Set([
    "daily_saturated_fat_g",
    "daily_sugar_g",
    "daily_added_sugar_g",
    "daily_alcohol_g",
    "daily_caffeine_mg",
    "daily_sodium_mg",
]);

/** Whether a value is a goal at all, by the column's direction. */
export function isActiveGoal(
    column: DailyGoalColumn,
    value: number | null | undefined,
): value is number {
    if (value == null || !Number.isFinite(value)) return false;
    return LIMIT_COLUMNS.has(column) ? value >= 0 : value > 0;
}

/** The goals one weekday sets differently from the default. */
export type WeekdayOverrides = Partial<Record<DailyGoalColumn, number>>;

/** Overrides by ISO weekday, "1" (Monday) to "7" (Sunday). */
export type WeekdayGoals = Record<string, WeekdayOverrides>;

export type DailyGoals = Partial<Record<DailyGoalColumn, number | null>> & {
    rebalance?: RebalanceState | null;
    weekday_goals?: WeekdayGoals | null;
};

/** The goals with the date's weekday overrides applied. `weekday_goals` itself
 * stays on the result, so a reader can still tell a schedule exists. */
export function applyWeekday<G extends DailyGoals>(goals: G, date: string): G {
    if (!goals.weekday_goals) return goals;
    const weekday = new Date(date + "T00:00:00Z").getUTCDay() || 7;
    return { ...goals, ...goals.weekday_goals[weekday] };
}

/** Apply only the approved local date and base. A new recurring target never
 * silently inherits a cut approved against a different one. A new time zone
 * pauses today's and future cuts. Past dates keep theirs, so moving does not
 * rewrite history. The zone in force on a past date is not stored, so a cut
 * that was paused on its own day also counts once that day has passed. */
export function goalsWithAdjustment<G extends DailyGoals>(
    goals: G,
    date: string,
    tz: string,
    today?: string,
): G {
    const base = applyWeekday(goals, date);
    const entry = goals.rebalance?.days[date];
    if (!entry || entry.base !== base.daily_calories) return base;
    if (entry.tz !== tz && date >= (today ?? todayInTz(tz))) return base;
    return { ...base, daily_calories: entry.base - entry.reduction };
}

/** The columns at least one weekday overrides. */
export function scheduledColumns(
    goals: DailyGoals | null | undefined,
): ReadonlySet<DailyGoalColumn> {
    const days = Object.values(goals?.weekday_goals ?? {});
    return new Set(
        DAILY_GOAL_COLUMNS.filter((c) => days.some((d) => d[c] !== undefined)),
    );
}

/** The goals judged on each date: before `today` the ones in effect then, from
 * today on the current ones, with the date's weekday overrides applied. */
export function dailyGoalsResolver(
    current: DailyGoals | null | undefined,
    history: readonly NutritionGoalsHistoryRow[],
    today: string,
    tz: string,
): (date: string) => DailyGoals | null {
    const lookup = goalsOnDateResolver(history, tz);
    return (date) => {
        if (date < today || current === undefined) {
            const row = lookup(date);
            if (row) return row.goals;
        }
        return current ? goalsWithAdjustment(current, date, tz, today) : null;
    };
}

export type GoalTarget = (date: string) => number | null;

export function calorieTargetResolver(
    current: DailyGoals | null | undefined,
    history: readonly NutritionGoalsHistoryRow[],
    today: string,
    tz: string,
): GoalTarget {
    const goalsOn = dailyGoalsResolver(current, history, today, tz);
    return (date) => goalsOn(date)?.daily_calories ?? null;
}

/** Per-date targets for a range, for the goals some weekday overrides. A goal
 * no weekday overrides is absent: a range judges it against the current value,
 * as it does with no schedule at all. */
export interface GoalSchedule {
    readonly columns: ReadonlySet<DailyGoalColumn>;
    /** The scheduled columns' values on a date. */
    on(date: string): Partial<Record<DailyGoalColumn, number | null>>;
    /** One goal by date, or undefined when no weekday overrides it. */
    target(column: DailyGoalColumn): GoalTarget | undefined;
}

export function goalSchedule(
    current: DailyGoals,
    history: readonly NutritionGoalsHistoryRow[],
    today: string,
    tz: string,
): GoalSchedule {
    const columns = new Set(scheduledColumns(current));
    if (current.rebalance && Object.keys(current.rebalance.days).length)
        columns.add("daily_calories");
    const goalsOn = dailyGoalsResolver(current, history, today, tz);
    // A past date from before the goal was set has none of its own. It takes
    // the current one, as it would without a weekday override; otherwise a new
    // goal would be missing from every range reaching back before it.
    const valueOn = (column: DailyGoalColumn, date: string) => {
        const then = goalsOn(date)?.[column];
        return isActiveGoal(column, then)
            ? then
            : (applyWeekday(current, date)[column] ?? null);
    };
    return {
        columns,
        on: (date) =>
            Object.fromEntries([...columns].map((c) => [c, valueOn(c, date)])),
        target: (column) =>
            columns.has(column) ? (date) => valueOn(column, date) : undefined,
    };
}

/** The mean of one goal over `dates`, or null unless every date has one. */
export function averageTarget(
    dates: readonly string[],
    target: GoalTarget,
    column: DailyGoalColumn,
): number | null {
    if (!dates.length) return null;
    let total = 0;
    for (const date of dates) {
        const value = target(date);
        if (!isActiveGoal(column, value)) return null;
        total += value;
    }
    return total / dates.length;
}

/** What set_nutrition_goals takes per weekday: null clears a day, or one goal
 * on it; anything left out keeps its value. */
export type WeekdayGoalsInput = Record<
    string,
    Partial<Record<DailyGoalColumn, number | null>> | null
>;

/** Sets one goal on one day in place: null clears it, undefined leaves it. */
function setWeekdayGoal(
    schedule: WeekdayGoals,
    day: string,
    column: DailyGoalColumn,
    value: number | null | undefined,
): void {
    if (value === undefined) return;
    const goals = (schedule[day] ??= {});
    if (value === null) delete goals[column];
    else goals[column] = value;
}

/** Applies `weekdayGoals` to the schedule in place. */
function applyWeekdayGoals(
    schedule: WeekdayGoals,
    weekdayGoals: WeekdayGoalsInput,
): void {
    for (const [day, goals] of Object.entries(weekdayGoals)) {
        if (goals === null) delete schedule[day];
        else
            for (const c of DAILY_GOAL_COLUMNS)
                setWeekdayGoal(schedule, day, c, goals[c]);
    }
}

/** Applies the calories-only input to the schedule in place, null clearing
 * every day's calories. Returns the days on which `weekdayGoals` gives
 * different ones. */
function applyWeekdayCalories(
    schedule: WeekdayGoals,
    weekdayCalories: Record<string, number | null> | null,
    weekdayGoals: WeekdayGoalsInput | null | undefined,
): string[] {
    const conflicts: string[] = [];
    const days =
        weekdayCalories ??
        Object.fromEntries(
            [1, 2, 3, 4, 5, 6, 7].map((day) => [String(day), null]),
        );
    for (const [day, kcal] of Object.entries(days)) {
        const given = weekdayGoals?.[day]?.daily_calories;
        if (given !== undefined && given !== kcal) conflicts.push(day);
        setWeekdayGoal(schedule, day, "daily_calories", kcal);
    }
    return conflicts;
}

/**
 * The stored schedule with one call's changes applied; null when no override is
 * left. `weekdayCalories` is the older calories-only input, kept for clients
 * that still send it: its null clears the calorie overrides and leaves the
 * other goals' alone. `conflicts` names the days on which the two inputs give
 * different calories.
 */
export function mergeWeekdayGoals(
    stored: WeekdayGoals | null | undefined,
    weekdayGoals: WeekdayGoalsInput | null | undefined,
    weekdayCalories: Record<string, number | null> | null | undefined,
): { schedule: WeekdayGoals | null; conflicts: string[] } {
    const schedule: WeekdayGoals = {};
    if (weekdayGoals !== null)
        for (const [day, goals] of Object.entries(stored ?? {}))
            schedule[day] = { ...goals };

    applyWeekdayGoals(schedule, weekdayGoals ?? {});
    const conflicts =
        weekdayCalories === undefined
            ? []
            : applyWeekdayCalories(schedule, weekdayCalories, weekdayGoals);

    for (const [day, goals] of Object.entries(schedule))
        if (!Object.keys(goals).length) delete schedule[day];
    return {
        schedule: Object.keys(schedule).length ? schedule : null,
        conflicts,
    };
}

export type GoalValues = {
    weekday_goals?: WeekdayGoals | null;
    rebalance?: RebalanceState | null;
} & Record<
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
    const lookup = goalSetResolver(history, tz);
    return (date) => {
        const found = lookup(date);
        return (
            found && {
                ...found,
                goals: goalsWithAdjustment(found.goals, date, tz),
            }
        );
    };
}

/** The same walk, with the defaults and the weekday overrides still apart: the
 * goal set as the user saved it, one object per history row. */
export function goalSetResolver(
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
            if (history[i]!.rebalance) g.rebalance = history[i]!.rebalance;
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
        return { goals, assumed: found < 0 };
    };
}

/** The goal columns of a row, with numeric strings (PostgREST returns
 * `numeric` columns as numbers, but be strict) coerced and anything else null. */
export function pickGoals(
    row: Partial<Record<GoalColumn | "weekday_goals", unknown>>,
): GoalValues {
    const out = {} as GoalValues;
    for (const col of GOAL_COLUMNS) {
        const v = row[col];
        const n = typeof v === "string" ? Number(v) : v;
        out[col] = typeof n === "number" && Number.isFinite(n) ? n : null;
    }
    if (row.weekday_goals != null)
        out.weekday_goals = row.weekday_goals as WeekdayGoals;
    return out;
}

/** Whether two goal sets hold the same values, column by column. */
export function sameGoals(a: GoalValues, b: GoalValues): boolean {
    for (let day = 1; day <= 7; day++) {
        const x = a.weekday_goals?.[day];
        const y = b.weekday_goals?.[day];
        if (DAILY_GOAL_COLUMNS.some((c) => x?.[c] !== y?.[c])) return false;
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
        | (Partial<Record<GoalColumn | "weekday_goals", unknown>> & {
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
