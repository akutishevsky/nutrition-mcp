// Nutrition Wrapped: one calendar year of a user's log, summed into the
// figures the /wrapped page tells as a story (GET /api/dashboard/wrapped in
// src/dashboard-api.ts reads the rows; public/wrapped.js renders them).
//
// Pure: no Supabase, no Hono. Every date is a local date in the user's
// timezone, bucketed as the tools bucket it (buildDailyBuckets' sums,
// goalsOnDate, dailyAverages/trendSeries), so a day here is the same day
// get_nutrition_summary or the calendar reports. A goal day is one the
// dashboard calendar marks "on" (buildCalendarDays in src/dashboard-api.ts:
// calendarStatus of the day's rounded calorie total, within CALENDAR_BAND of
// the calorie goal in effect that day).
//
// Cost: one Intl.DateTimeFormat per call, one formatToParts per row, and one
// walk over the goals history (goalsOnDateResolver) for the whole year.
// Measured on ~3,000 meals, 50 goal rows and 200 weigh-ins (7 runs, one
// Windows dev machine): 340-750 ms before (a formatter per helper call, and
// goalsOnDate scanning the history for every logged day), 12-26 ms after,
// with identical output.
//
// The year: in December the current year is offered (it is nearly over);
// from January through November, the year before. Only those two years are
// readable. A year still in progress ends at the user's local today and is
// flagged `partial`.
import { calendarStatus } from "./calendar-status.js";
import {
    calorieTargetResolver,
    type DailyGoals,
    type NutritionGoalsHistoryRow,
} from "./goals-history.js";
import type { MealItemValues } from "./meal-items.js";
import { lineDescription, lineItems } from "./partner-text.js";
import {
    alcoholTrackingEnabledFromProfile,
    preferredWeightUnitFromProfile,
    type Meal,
    type Profile,
    type WaterEntry,
} from "./supabase.js";
import { shiftLocalDate } from "./tz.js";
import type { WeightUnit } from "./units.js";
import { dailyAverages, trendSeries, type WeightRow } from "./weight-trend.js";

/** Fewer logged days than this and the story is not told (`enough: false`). */
export const WRAPPED_MIN_LOGGED_DAYS = 14;
/** Most entries in `top_foods`. */
export const WRAPPED_TOP_FOODS = 5;
/** Longest food name in `top_foods`, and first meal description. */
export const WRAPPED_FOOD_NAME_MAX = 60;
export const WRAPPED_FIRST_MEAL_MAX = 80;
/** Days of weigh-ins read before January 1 so the weight trend's first
 * in-year value is warmed up like its last. */
export const TREND_WARMUP_DAYS = 60;
/** The payload's shape version. */
export const WRAPPED_VERSION = 1;

export interface WrappedMonth {
    month: string;
    logged_days: number;
    goal_days: number | null;
}

export interface WrappedStats {
    v: 1;
    year: number;
    start: string;
    end: string;
    partial: boolean;
    enough: boolean;
    min_days: number;
    logged_days: number;
    meals: number;
    longest_streak: number;
    totals: {
        calories: number;
        protein_g: number;
        carbs_g: number;
        fat_g: number;
        water_ml: number;
        caffeine_mg: number | null;
        fiber_g: number | null;
    };
    per_day: { calories: number | null; protein_g: number | null };
    top_foods: { name: string; count: number }[];
    common_hour: number | null;
    busiest_weekday: number | null;
    months: WrappedMonth[];
    best_month: string | null;
    goal_days: number | null;
    weight: { start_g: number; end_g: number; change_g: number } | null;
    weight_unit: WeightUnit;
    first_meal: { date: string; description: string } | null;
}

export interface WrappedInput {
    year: number;
    /** The user's local today, YYYY-MM-DD. */
    today: string;
    tz: string;
    /** Meals of the year's range (extra rows outside it are ignored). */
    meals: readonly Meal[];
    water: readonly WaterEntry[];
    /** Ingredients by meal id; a meal with items is counted by its items'
     * names in top_foods. */
    items: ReadonlyMap<string, readonly MealItemValues[]>;
    /** Goals history ascending, merged with the current goals row. */
    history: readonly NutritionGoalsHistoryRow[];
    /** The current goals row. When given, today is judged against it, as
     * the dashboard calendar judges today (and any later date) against the
     * current goal rather than history; when omitted, history decides every
     * day, which matches except while two goal saves race. */
    goals?: DailyGoals | null;
    /** Weigh-ins of the year, plus up to TREND_WARMUP_DAYS before it to warm
     * the trend up (rows after the range are ignored). */
    weights: readonly WeightRow[];
    profile: Profile | null;
}

// ---------- the year ----------

function yearOf(today: string): number {
    return Number(today.slice(0, 4));
}

/** December: this year; any other month: last year. */
export function wrappedDefaultYear(today: string): number {
    const y = yearOf(today);
    return today.slice(5, 7) === "12" ? y : y - 1;
}

/** The years a caller may ask for: last year and this one. */
export function wrappedAllowedYears(today: string): number[] {
    const y = yearOf(today);
    return [y - 1, y];
}

/** January 1 through December 31, or through today for a year in progress. */
export function wrappedRange(
    year: number,
    today: string,
): { start: string; end: string } {
    const start = `${year}-01-01`;
    const last = `${year}-12-31`;
    return { start, end: today < last ? today : last };
}

// ---------- food names ----------

// Sentence punctuation a name may trail ("Oatmeal." vs "Oatmeal"), never a
// closing bracket or quote, which belongs to the name.
const TRAILING_PUNCT = /[\s.,;:!?…。、，！？]+$/u;

/** The grouping key for a food name: NFKC, trimmed, inner whitespace
 * collapsed, lower-cased, trailing punctuation stripped. "" for none. */
export function normalizeFoodName(s: string): string {
    return s
        .normalize("NFKC")
        .replace(/\s+/gu, " ")
        .trim()
        .toLowerCase()
        .replace(TRAILING_PUNCT, "");
}

function displayName(s: string): string {
    return s.normalize("NFKC").replace(/\s+/gu, " ").trim();
}

function clip(s: string, max: number): string {
    const chars = [...s];
    return chars.length > max
        ? chars
              .slice(0, max - 1)
              .join("")
              .trimEnd() + "…"
        : s;
}

// ---------- compute ----------

const r0 = (n: number) => Math.round(n);

function positive(v: unknown): number | null {
    const n = typeof v === "string" ? Number(v) : v;
    return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
}

/** Index of the largest count; ties go to the lowest index. Null when all
 * counts are zero. */
function argMax(counts: readonly number[]): number | null {
    let best: number | null = null;
    for (let i = 0; i < counts.length; i++) {
        if (counts[i]! > 0 && (best === null || counts[i]! > counts[best]!))
            best = i;
    }
    return best;
}

const WEEKDAY: Readonly<Record<string, number>> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
};

/** An instant's local date, wall clock and weekday in one zone. */
export interface LocalStamp {
    /** YYYY-MM-DD, as dateInTz. */
    date: string;
    /** HH:mm:ss, as formatLocalDateTime's time. */
    clock: string;
    /** 0 = Sunday, as dowInTz. */
    dow: number;
}

/**
 * dateInTz, formatLocalDateTime and dowInTz in one formatToParts call, with
 * the Intl.DateTimeFormat built once per zone rather than once per call
 * (constructing one costs far more than formatting with it).
 */
export function localStamper(tz: string): (instant: string) => LocalStamp {
    const fmt = new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        hour12: false,
        weekday: "short",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
    });
    return (instant) => {
        let y = "";
        let mo = "";
        let d = "";
        let h = "";
        let mi = "";
        let s = "";
        let wd = "";
        for (const p of fmt.formatToParts(new Date(instant))) {
            switch (p.type) {
                case "year":
                    y = p.value;
                    break;
                case "month":
                    mo = p.value;
                    break;
                case "day":
                    d = p.value;
                    break;
                case "hour":
                    h = p.value === "24" ? "00" : p.value;
                    break;
                case "minute":
                    mi = p.value;
                    break;
                case "second":
                    s = p.value;
                    break;
                case "weekday":
                    wd = p.value;
                    break;
            }
        }
        return {
            date: `${y}-${mo}-${d}`,
            clock: `${h}:${mi}:${s}`,
            dow: WEEKDAY[wd] ?? 0,
        };
    };
}

/** One local day's sums. The macro sums add `?? 0` as buildDailyBuckets
 * does (the year's totals); `kcal` adds `Number(x) || 0` as
 * buildCalendarDays does (the goal-day judgement). */
interface Day {
    date: string;
    meals: number;
    calories: number;
    protein_g: number;
    carbs_g: number;
    fat_g: number;
    waterMl: number;
    kcal: number;
}

/** A meal of the year with its local stamp. */
interface StampedMeal {
    m: Meal;
    at: LocalStamp;
}

function hasAlcohol(row: { alcohol_g?: unknown }): boolean {
    return (Number(row.alcohol_g) || 0) > 0;
}

/** Every date of the range, then each row into its day: buildDailyBuckets'
 * layout and sums, in the same order. */
function buildDays(
    start: string,
    end: string,
    stamped: readonly StampedMeal[],
    water: readonly WaterEntry[],
    stamp: (instant: string) => LocalStamp,
): Day[] {
    const byDate = new Map<string, Day>();
    for (let d = start; d <= end; d = shiftLocalDate(d, 1)) {
        byDate.set(d, {
            date: d,
            meals: 0,
            calories: 0,
            protein_g: 0,
            carbs_g: 0,
            fat_g: 0,
            waterMl: 0,
            kcal: 0,
        });
    }
    for (const { m, at } of stamped) {
        const b = byDate.get(at.date)!;
        b.meals++;
        b.calories += m.calories ?? 0;
        b.protein_g += m.protein_g ?? 0;
        b.carbs_g += m.carbs_g ?? 0;
        b.fat_g += m.fat_g ?? 0;
        b.kcal += Number(m.calories) || 0;
    }
    for (const w of water) {
        const b = byDate.get(stamp(w.logged_at).date);
        if (b) b.waterMl += w.amount_ml;
    }
    return [...byDate.values()];
}

/** Longest run of consecutive logged days. */
function longestLoggedRun(days: readonly Day[]): number {
    let streak = 0;
    let longest = 0;
    for (const b of days) {
        streak = b.meals > 0 ? streak + 1 : 0;
        if (streak > longest) longest = streak;
    }
    return longest;
}

/** Partial nutrients: null when no meal of the year recorded them. */
function sumPartial(
    meals: readonly Meal[],
    key: "caffeine_mg" | "fiber_g",
): number | null {
    let any = false;
    let total = 0;
    for (const m of meals) {
        const v = m[key];
        if (v == null) continue;
        any = true;
        total += Number(v) || 0;
    }
    return any ? r0(total) : null;
}

/** Goal days: logged days the dashboard calendar marks "on", judged
 * exactly as buildCalendarDays judges them: the day's calories summed with
 * Number(x) || 0 and rounded, the day's meal count, and the positive
 * calorie goal in effect (from history before today; the current goal,
 * when given, for today). Null when no calorie goal was ever set. */
function goalDates(
    logged: readonly Day[],
    { goals, history, today, tz }: WrappedInput,
): Set<string> | null {
    const everGoal =
        history.some((row) => positive(row.daily_calories) !== null) ||
        positive(goals?.daily_calories) !== null;
    if (!everGoal) return null;
    const metDates = new Set<string>();
    const target = calorieTargetResolver(goals, history, today, tz);
    for (const b of logged) {
        const g = positive(target(b.date));
        if (calendarStatus(Math.round(b.kcal), b.meals, g) === "on")
            metDates.add(b.date);
    }
    return metDates;
}

/** Months, January through end's month. */
function buildMonths(
    year: number,
    end: string,
    logged: readonly Day[],
    metDates: ReadonlySet<string> | null,
): WrappedMonth[] {
    const months: WrappedMonth[] = [];
    const lastMonth = Number(end.slice(5, 7));
    for (let m = 1; m <= lastMonth; m++) {
        const key = `${year}-${String(m).padStart(2, "0")}`;
        const days = logged.filter((b) => b.date.startsWith(key));
        months.push({
            month: key,
            logged_days: days.length,
            goal_days: metDates
                ? days.filter((b) => metDates.has(b.date)).length
                : null,
        });
    }
    return months;
}

/** The month with the most logged days, then the most goal days, then the
 * earliest. Null when nothing was logged. */
function bestMonth(months: readonly WrappedMonth[]): WrappedMonth | null {
    let best: WrappedMonth | null = null;
    for (const m of months) {
        if (m.logged_days === 0) continue;
        if (
            best === null ||
            m.logged_days > best.logged_days ||
            (m.logged_days === best.logged_days &&
                (m.goal_days ?? 0) > (best.goal_days ?? 0))
        )
            best = m;
    }
    return best;
}

/** The food names one meal counts towards: its items' names, or its own
 * description when it has none. Anything with alcohol is left out unless the
 * user tracks it. */
function foodNames(
    m: Meal,
    mealItems: readonly MealItemValues[] | undefined,
    alcoholOn: boolean,
): string[] {
    const items = lineItems(m, mealItems) ?? [];
    if (items.length > 0)
        return items
            .filter((i) => alcoholOn || !hasAlcohol(i))
            .map((i) => i.name);
    return alcoholOn || !hasAlcohol(m) ? [lineDescription(m)] : [];
}

/** Most frequent spelling; a tie keeps the one seen first. */
function commonSpelling(spellings: ReadonlyMap<string, number>): string {
    let name = "";
    let n = 0;
    for (const [s, c] of spellings) {
        if (c > n) {
            name = s;
            n = c;
        }
    }
    return name;
}

/** Top foods, counted once per meal per name. */
function topFoods(
    meals: readonly Meal[],
    items: WrappedInput["items"],
    alcoholOn: boolean,
): WrappedStats["top_foods"] {
    const foods = new Map<
        string,
        { count: number; first: number; spellings: Map<string, number> }
    >();
    let order = 0;
    for (const m of meals) {
        const seen = new Set<string>();
        for (const name of foodNames(m, items.get(m.id), alcoholOn)) {
            const key = normalizeFoodName(name ?? "");
            if (key === "" || seen.has(key)) continue;
            seen.add(key);
            const f = foods.get(key) ?? {
                count: 0,
                first: order++,
                spellings: new Map<string, number>(),
            };
            f.count++;
            const spelled = displayName(name);
            f.spellings.set(spelled, (f.spellings.get(spelled) ?? 0) + 1);
            foods.set(key, f);
        }
    }
    return [...foods.values()]
        .sort((a, b) => b.count - a.count || a.first - b.first)
        .slice(0, WRAPPED_TOP_FOODS)
        .map((f) => ({
            name: clip(commonSpelling(f.spellings), WRAPPED_FOOD_NAME_MAX),
            count: f.count,
        }));
}

/** Common hour (bare-date imports sit at exactly 12:00 local: skipped) and
 * busiest weekday. */
function mealTiming(
    stamped: readonly StampedMeal[],
): Pick<WrappedStats, "common_hour" | "busiest_weekday"> {
    const hours = new Array<number>(24).fill(0);
    const weekdays = new Array<number>(7).fill(0);
    for (const { at } of stamped) {
        weekdays[at.dow]!++;
        if (at.clock === "12:00:00") continue;
        hours[Number(at.clock.slice(0, 2))]!++;
    }
    return { common_hour: argMax(hours), busiest_weekday: argMax(weekdays) };
}

/** Weight: the smoothed trend at the year's first and last weigh-in day.
 * The trend runs over every row given (the route reads TREND_WARMUP_DAYS
 * before January 1 too), so both ends are equally smoothed rather than a
 * raw first reading against a smoothed last one. */
function weightChange(
    weights: readonly WeightRow[],
    start: string,
    end: string,
    tz: string,
    stamp: (instant: string) => LocalStamp,
): WrappedStats["weight"] {
    const series = trendSeries(
        dailyAverages(
            weights.filter((w) => stamp(w.logged_at).date <= end),
            tz,
        ),
    );
    const yearPoints = series.filter((p) => p.date >= start && p.date <= end);
    if (yearPoints.length < 2) return null;
    const startG = r0(yearPoints[0]!.trend_g);
    const endG = r0(yearPoints[yearPoints.length - 1]!.trend_g);
    return { start_g: startG, end_g: endG, change_g: endG - startG };
}

export function computeWrapped(input: WrappedInput): WrappedStats {
    const { year, today, tz } = input;
    const { start, end } = wrappedRange(year, today);
    const alcoholOn = alcoholTrackingEnabledFromProfile(input.profile);
    const stamp = localStamper(tz);

    // Only the range's rows, oldest first (logged_at, then id), so every
    // "first" and every tie below is deterministic. Each row is stamped once.
    const inRange = (d: string) => d >= start && d <= end;
    const stamped = input.meals
        .map((m) => ({ m, at: stamp(m.logged_at) }))
        .filter((x) => inRange(x.at.date))
        .sort(
            (a, b) =>
                a.m.logged_at.localeCompare(b.m.logged_at) ||
                a.m.id.localeCompare(b.m.id),
        );
    const meals = stamped.map((x) => x.m);

    const buckets = buildDays(start, end, stamped, input.water, stamp);
    const logged = buckets.filter((b) => b.meals > 0);
    const loggedDays = logged.length;

    let calories = 0;
    let protein = 0;
    let carbs = 0;
    let fat = 0;
    let waterMl = 0;
    for (const b of buckets) {
        calories += b.calories;
        protein += b.protein_g;
        carbs += b.carbs_g;
        fat += b.fat_g;
        waterMl += b.waterMl;
    }

    const metDates = goalDates(logged, input);
    const months = buildMonths(year, end, logged, metDates);
    const foods = topFoods(meals, input.items, alcoholOn);
    const timing = mealTiming(stamped);
    const weight = weightChange(input.weights, start, end, tz, stamp);

    // First meal of the year, with the same alcohol exclusion as top_foods.
    const first = stamped.find(({ m }) => alcoholOn || !hasAlcohol(m));

    return {
        v: WRAPPED_VERSION,
        year,
        start,
        end,
        partial: end < `${year}-12-31`,
        enough: loggedDays >= WRAPPED_MIN_LOGGED_DAYS,
        min_days: WRAPPED_MIN_LOGGED_DAYS,
        logged_days: loggedDays,
        meals: meals.length,
        longest_streak: longestLoggedRun(buckets),
        totals: {
            calories: r0(calories),
            protein_g: r0(protein),
            carbs_g: r0(carbs),
            fat_g: r0(fat),
            water_ml: r0(waterMl),
            caffeine_mg: sumPartial(meals, "caffeine_mg"),
            fiber_g: sumPartial(meals, "fiber_g"),
        },
        per_day: {
            calories: loggedDays > 0 ? r0(calories / loggedDays) : null,
            protein_g: loggedDays > 0 ? r0(protein / loggedDays) : null,
        },
        top_foods: foods,
        ...timing,
        months,
        best_month: bestMonth(months)?.month ?? null,
        goal_days: metDates ? metDates.size : null,
        weight,
        weight_unit: preferredWeightUnitFromProfile(input.profile) ?? "kg",
        first_meal: first
            ? {
                  date: first.at.date,
                  description: clip(
                      displayName(lineDescription(first.m)),
                      WRAPPED_FIRST_MEAL_MAX,
                  ),
              }
            : null,
    };
}
