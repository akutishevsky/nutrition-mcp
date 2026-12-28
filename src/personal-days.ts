import { countedActivity, sumActivity } from "./activity.js";
import {
    dailyGoalsResolver,
    isActiveGoal,
    type DailyGoalColumn,
} from "./goals-history.js";
import { buildDailyBuckets } from "./insights.js";
import {
    getActivityInRange,
    getGoalsSnapshot,
    getMealsInRange,
    getProfile,
    getWaterInRange,
    getWeightInRange,
    timezoneFromProfile,
} from "./supabase.js";
import { dateInTz } from "./tz.js";

const readers = {
    getProfile,
    getGoalsSnapshot,
    getActivityInRange,
    getMealsInRange,
    getWaterInRange,
    getWeightInRange,
};
export async function readDays(
    userId: string,
    start: string,
    end: string,
    db = readers,
    now = new Date(),
) {
    const profile = await db.getProfile(userId);
    const timezone = timezoneFromProfile(profile) ?? "UTC";
    const alcohol = profile?.alcohol_tracking_enabled;
    const range = [userId, start, end, timezone] as const;
    const [meals, water, weights, activity, { current, history }] =
        await Promise.all([
            db.getMealsInRange(...range),
            db.getWaterInRange(...range),
            db.getWeightInRange(...range),
            db.getActivityInRange(...range),
            db.getGoalsSnapshot(userId),
        ]);
    const goalsOn = dailyGoalsResolver(
        current,
        history,
        dateInTz(now, timezone),
        timezone,
    );
    const local = (row: { logged_at: string }) =>
        dateInTz(row.logged_at, timezone);
    const recordedWater = new Set(water.map(local));
    // Range readers sort by logged_at then id; last value wins.
    const weight = new Map(weights.map((w) => [local(w), w.weight_g / 1000]));
    const workouts = Map.groupBy(countedActivity(activity, timezone), local);
    const days = buildDailyBuckets(meals, water, start, end, timezone).map(
        (b) => {
            const goals = goalsOn(b.date);
            const target = (key: DailyGoalColumn) => {
                const value = goals?.[key];
                return isActiveGoal(key, value) ? value : null;
            };
            // Buckets sum absent values as zero. Preserve the distinction for API clients.
            const total = (
                key:
                    | "calories"
                    | "protein_g"
                    | "carbs_g"
                    | "fat_g"
                    | "alcohol_g",
            ) => (b.meals.some((m) => m[key] != null) ? b[key] : null);
            const entries = workouts.get(b.date);
            return {
                date: b.date,
                calories_kcal: total("calories"),
                protein_g: total("protein_g"),
                carbs_g: total("carbs_g"),
                fat_g: total("fat_g"),
                water_ml: recordedWater.has(b.date) ? b.waterMl : null,
                weight_kg: weight.get(b.date) ?? null,
                active_calories_kcal: entries
                    ? sumActivity(entries).burned_kcal
                    : null,
                ...(alcohol ? { alcohol_g: total("alcohol_g") } : {}),
                goals: {
                    calories_kcal: target("daily_calories"),
                    protein_g: target("daily_protein_g"),
                    carbs_g: target("daily_carbs_g"),
                    fat_g: target("daily_fat_g"),
                    water_ml: target("daily_water_ml"),
                    ...(alcohol
                        ? { alcohol_g: target("daily_alcohol_g") }
                        : {}),
                },
            };
        },
    );
    return { timezone, days };
}
