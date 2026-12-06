// A day's calorie status against its goal, as the dashboard calendar colors
// it. Pure and dependency-free so both src/dashboard-api.ts (the calendar)
// and src/wrapped.ts (goal days) judge a day the same way.

/** A day is "on" target within this share of the calorie goal. */
export const CALENDAR_BAND = 0.05;

export type CalendarStatus = "none" | "under" | "on" | "over";

/**
 * Where a day's calories sit against its goal. "none" when nothing was logged
 * or there is no positive calorie goal to judge against (the day's `goal` is
 * then null and `mealCount` tells the two apart). Within CALENDAR_BAND of the
 * goal is "on".
 */
export function calendarStatus(
    calories: number | null,
    mealCount: number,
    goal: number | null,
): CalendarStatus {
    if (mealCount === 0 || calories === null) return "none";
    if (goal === null || !(goal > 0)) return "none";
    const band = goal * CALENDAR_BAND;
    if (calories - goal > band) return "over";
    if (goal - calories > band) return "under";
    return "on";
}
