// The nutrition digest behind get_digest and its widget (digest.html): one
// period — yesterday, today so far, the last 7 or the last 30 days — with the
// previous period beside it, goal statuses, trends, the nutrient table, water
// and weight, the day's meals or the period's logging habits, a few
// highlights, and (today only) what remains of the day's goals.
//
// Pure: no Supabase, no Hono, never imports mcp.ts. The handler reads one
// 61-day window of meals, water and weigh-ins and hands it here with the
// goals, the profile's units and the clock, so every rule below is unit-tested
// against fixtures (src/digest.test.ts).
//
// Translation-safe by construction. The widget assembles every visible string
// from WIDGET_STRINGS (the `digest` namespace in src/copy/widgets.ts), so this
// module sends codes, keys and numbers, never English sentences. The one
// English text it builds is `digestText`, the model-facing content.
//
// Descriptive only. Highlights and "the rest of today" state facts drawn from
// the user's own log — a food is named only when the user has logged it
// before — and never suggest what to do. No goal is ever invented: without a
// goal a metric carries no status, and without any goals the digest carries
// no verdict and no score.

import {
    averageTarget,
    isActiveGoal,
    type DailyGoalColumn,
    type GoalSchedule,
    type GoalTarget,
} from "./goals-history.js";
import type { DrinkUnit } from "./alcohol.js";
import type { MealItemValues } from "./meal-items.js";
import type {
    Meal,
    NutritionGoals,
    WaterEntry,
    WeightEntry,
} from "./supabase.js";
import { localClock } from "./meal-times.js";
import { lineDescription, lineItems } from "./partner-text.js";
import { dateInTz, shiftLocalDate } from "./tz.js";
import { daysBetween } from "./weight-trend.js";
import { fromGrams, type WeightUnit } from "./units.js";

export const DIGEST_PERIODS = [
    "yesterday",
    "today",
    "last_7_days",
    "last_30_days",
] as const;
export type DigestPeriod = (typeof DIGEST_PERIODS)[number];

/** How far back the handler reads: the 30-day period plus the 30 days before
 * it, plus today. Also the horizon of the calorie streak and of the "logged
 * before" food lookups. */
export const DIGEST_HISTORY_DAYS = 60;

/** Meals listed per day in the range view's day popover, and per day in the
 * day view; items listed per meal. Caps, so a pathological day cannot make
 * the payload disproportionate to the request. */
export const DIGEST_MEALS_PER_DAY = 40;
export const DIGEST_ITEMS_PER_MEAL = 30;
/** Characters kept of a meal or item name in the payload. */
export const DIGEST_NAME_MAX = 200;

export const DIGEST_METRICS = [
    "calories",
    "protein_g",
    "carbs_g",
    "fat_g",
    "fiber_g",
    "sugar_g",
    "added_sugar_g",
    "saturated_fat_g",
    "trans_fat_g",
    "sodium_mg",
    "caffeine_mg",
    "alcohol_g",
    "water_ml",
] as const;
export type DigestMetric = (typeof DIGEST_METRICS)[number];

/** What a goal on a metric means. Calories is a budget (on target within 90 %
 * to 100 % of it); protein, carbs, fat, fiber and water are targets to reach,
 * as set_nutrition_goals describes them; the rest are limits to stay under.
 * Trans fat has no goal at all. */
export type DigestKind = "budget" | "target" | "limit" | "none";
const KIND: Record<DigestMetric, DigestKind> = {
    calories: "budget",
    protein_g: "target",
    carbs_g: "target",
    fat_g: "target",
    fiber_g: "target",
    sugar_g: "limit",
    added_sugar_g: "limit",
    saturated_fat_g: "limit",
    trans_fat_g: "none",
    sodium_mg: "limit",
    caffeine_mg: "limit",
    alcohol_g: "limit",
    water_ml: "target",
};

type Unit = "kcal" | "g" | "mg" | "ml";
const UNIT: Record<DigestMetric, Unit> = {
    calories: "kcal",
    protein_g: "g",
    carbs_g: "g",
    fat_g: "g",
    fiber_g: "g",
    sugar_g: "g",
    added_sugar_g: "g",
    saturated_fat_g: "g",
    trans_fat_g: "g",
    sodium_mg: "mg",
    caffeine_mg: "mg",
    alcohol_g: "g",
    water_ml: "ml",
};

/** Nutrients whose NULL means "not recorded" (dayCarries in insights.ts): a
 * day carries one only when some meal has a value for it. Calories, protein,
 * carbs and fat have always summed a missing value as zero. */
const PARTIAL = new Set<DigestMetric>([
    "fiber_g",
    "sugar_g",
    "added_sugar_g",
    "saturated_fat_g",
    "trans_fat_g",
    "sodium_mg",
    "caffeine_mg",
    "alcohol_g",
]);

const GOAL_COLUMN: Partial<Record<DigestMetric, DailyGoalColumn>> = {
    calories: "daily_calories",
    protein_g: "daily_protein_g",
    carbs_g: "daily_carbs_g",
    fat_g: "daily_fat_g",
    fiber_g: "daily_fiber_g",
    sugar_g: "daily_sugar_g",
    added_sugar_g: "daily_added_sugar_g",
    saturated_fat_g: "daily_saturated_fat_g",
    sodium_mg: "daily_sodium_mg",
    caffeine_mg: "daily_caffeine_mg",
    alcohol_g: "daily_alcohol_g",
    water_ml: "daily_water_ml",
};

const EPS: Record<Unit, number> = { kcal: 0.5, g: 0.05, mg: 0.5, ml: 5 };

/** A metric's status for one value against its goal. `nr` = not recorded,
 * `none` = no goal set. */
export type DigestStatus = "over" | "near" | "togo" | "ok" | "nr" | "none";

export interface DigestInput {
    period: DigestPeriod;
    now: Date;
    tz: string;
    /** Every meal from DIGEST_HISTORY_DAYS before today through today. */
    meals: readonly Meal[];
    water: readonly WaterEntry[];
    weights: readonly WeightEntry[];
    /** The newest weigh-in overall, for "last 79.4 kg on 14 Aug" when the
     * window holds none. */
    latestWeight: WeightEntry | null;
    /** Ingredients of the reported day's meals, by meal id. */
    items: ReadonlyMap<string, readonly MealItemValues[]>;
    goals: NutritionGoals | null;
    /** Per-date targets for the goals some weekday overrides; a day is judged
     * against its own, and a range's row shows their mean. */
    schedule?: GoalSchedule;
    /** The drink unit, or null when alcohol tracking is off — then alcohol
     * appears nowhere in the digest. */
    alcohol: DrinkUnit | null;
    weightUnit: WeightUnit;
    locale: string;
    /** Credited active kcal by local date (YYYY-MM-DD), the days that carry
     * any (#270). Credited activity counts against intake: a day's food is
     * judged against the calorie goal plus that day's credit, while the goal
     * itself is reported as set. Absent or empty = no activity, and then
     * every figure is what it was before the credit existed. */
    credit?: ReadonlyMap<string, number>;
}

// ---------- small helpers ----------

const r0 = (n: number) => Math.round(n);
const r1 = (n: number) => Math.round(n * 10) / 10;
function rv(key: DigestMetric, n: number): number {
    const u = UNIT[key];
    return u === "kcal" || u === "ml" ? r0(n) : r1(n);
}
const rvn = (key: DigestMetric, n: number | null) =>
    n == null ? null : rv(key, n);

function mean(a: readonly (number | null)[]): number | null {
    const v = a.filter((x): x is number => x != null);
    return v.length ? v.reduce((p, q) => p + q, 0) / v.length : null;
}
const count = (a: readonly (number | null)[]) =>
    a.filter((x) => x != null).length;

function slope(a: readonly (number | null)[]): number {
    const pts = a
        .map((y, x) => [x, y] as const)
        .filter((p): p is readonly [number, number] => p[1] != null);
    if (pts.length < 3) return 0;
    const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
    const my = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    let nu = 0;
    let de = 0;
    for (const [x, y] of pts) {
        nu += (x - mx) * (y - my);
        de += (x - mx) * (x - mx);
    }
    return de ? nu / de : 0;
}

const clip = (s: string, max = DIGEST_NAME_MAX) =>
    s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s;
const nameKey = (s: string) => s.trim().toLowerCase();

function metricValue(m: Meal, key: DigestMetric): number | null {
    if (key === "water_ml") return null;
    const v = (m as unknown as Record<string, number | null | undefined>)[key];
    if (PARTIAL.has(key)) return v ?? null;
    return v ?? 0;
}

function goalOf(
    goals: NutritionGoals | null,
    key: DigestMetric,
): number | null {
    const col = GOAL_COLUMN[key];
    if (!goals || !col) return null;
    const g = goals[col] as number | null | undefined;
    if (g == null || !Number.isFinite(g)) return null;
    // A floor of 0 says nothing; a ceiling of 0 is a real limit ("none").
    if (KIND[key] === "limit") return g >= 0 ? g : null;
    return g > 0 ? g : null;
}

export function digestStatus(
    key: DigestMetric,
    t: number | null,
    g: number | null,
): DigestStatus {
    if (t == null) return "nr";
    if (g == null || KIND[key] === "none") return "none";
    const eps = EPS[UNIT[key]];
    if (key === "calories") {
        if (t > g + eps) return "over";
        return t >= 0.9 * g ? "ok" : "togo";
    }
    if (KIND[key] === "target") return t >= g - eps ? "ok" : "togo";
    if (t > g + eps) return "over";
    return g - t < 0.1 * g ? "near" : "ok";
}

/** Whether one day's value meets the goal: calories in the 90–100 % zone, a
 * target reached, a limit not passed. */
export function digestMet(key: DigestMetric, t: number, g: number): boolean {
    const eps = EPS[UNIT[key]];
    if (key === "calories") return t >= 0.9 * g && t <= g + eps;
    if (KIND[key] === "target") return t >= g - eps;
    return t <= g + eps;
}

// ---------- days ----------

interface DayVals {
    date: string;
    meals: Meal[];
    logged: boolean;
    v: Record<DigestMetric, number | null>;
}

function dayVals(
    date: string,
    meals: Meal[],
    water: readonly WaterEntry[],
): DayVals {
    const v = {} as Record<DigestMetric, number | null>;
    for (const key of DIGEST_METRICS) {
        if (key === "water_ml") {
            v[key] = water.length
                ? water.reduce((s, w) => s + w.amount_ml, 0)
                : null;
            continue;
        }
        if (!meals.length) {
            v[key] = null;
            continue;
        }
        const vals = meals.map((m) => metricValue(m, key));
        v[key] = vals.every((x) => x == null)
            ? null
            : vals.reduce<number>((s, x) => s + (x ?? 0), 0);
    }
    return { date, meals, logged: meals.length > 0, v };
}

interface Agg {
    t: number | null;
    rec: number;
    met: number;
    over: number;
}

/** The days a metric's average is taken over. */
const recordedDays = (list: readonly DayVals[], key: DigestMetric) =>
    list.filter((d) => (key === "water_ml" || d.logged) && d.v[key] != null);

/** `goalOn` gives a day's own goal when it differs from `g` (calories: the
 * goal plus the day's credited activity); without it every day uses `g`. */
function aggregate(
    list: readonly DayVals[],
    key: DigestMetric,
    g: number | null,
    goalOn?: (date: string) => number | null,
): Agg {
    const rec = recordedDays(list, key);
    const vals = rec.map((d) => d.v[key]!);
    const t = vals.length
        ? vals.reduce((a, b) => a + b, 0) / vals.length
        : null;
    if (g == null || KIND[key] === "none")
        return { t, rec: rec.length, met: 0, over: 0 };
    const eps = EPS[UNIT[key]];
    const gOf = (d: DayVals) => (goalOn ? goalOn(d.date) : g);
    const judged = rec.flatMap((d) => {
        const goal = gOf(d);
        return goal == null ? [] : [{ v: d.v[key]!, goal }];
    });
    return {
        t,
        rec: rec.length,
        met: judged.filter((d) => digestMet(key, d.v, d.goal)).length,
        over: judged.filter((d) => d.v > d.goal + eps).length,
    };
}

// ---------- payload types ----------

export interface DigestMetricRow {
    key: DigestMetric;
    /** The metric's kind when a goal is set, "none" otherwise. */
    kind: DigestKind;
    /** Day total, or the per-day average over the days that record it. */
    value: number | null;
    goal: number | null;
    status: DigestStatus;
    recorded_days: number;
    met_days: number;
    over_days: number;
}

type CalorieVerdictCode =
    | "cal_over"
    | "cal_on_track"
    | "cal_on_target"
    | "cal_just_under"
    | "cal_under"
    | "cal_mostly_on_target"
    | "cal_over_most"
    | "cal_under_most"
    | "cal_some";

export type DigestVerdictPart =
    | { c: CalorieVerdictCode }
    | { c: "over" | "short"; keys: DigestMetric[] }
    | { c: "all_met" | "no_miss" }
    | { c: "trend"; key: DigestMetric | "weight"; dir: "rising" | "falling" }
    | { c: "logged"; n: number; of: number }
    | { c: "miss"; key: DigestMetric; kind: "target" | "limit" };

export type DigestTrendDir = "rising" | "falling" | "no_clear" | "steady";

export interface DigestTrendCard {
    key: DigestMetric | "weight";
    dir: DigestTrendDir;
    /** good / bad against the goal's direction; neutral without a goal or a
     * move, and always neutral on sparse logs. */
    tone: "good" | "bad" | "neutral";
    /** Current and comparison means: the last 7 days vs the 7 before them in
     * the day view, the period vs the previous one in the range view. */
    a: number;
    b: number;
    /** The reported day's own value (day view), or null. */
    day_value: number | null;
    /** Daily values, oldest first: 14 days in the day view, the period in the
     * range view. Null = nothing logged that day. */
    series: (number | null)[];
    /** The previous period, aligned with `series` (range view only). */
    ghost: (number | null)[] | null;
    goal: number | null;
}

export interface DigestTrends {
    cards: DigestTrendCard[];
    also: { key: DigestMetric | "weight"; dir: "rising" | "falling" }[];
    mixed: (DigestMetric | "weight")[];
    steady: (DigestMetric | "weight")[];
    few: (DigestMetric | "weight")[];
}

export interface DigestMealItem {
    name: string;
    amount: number | null;
    unit: string | null;
    calories: number | null;
}

export interface DigestMeal {
    time: string;
    meal_type: string | null;
    name: string;
    calories: number;
    protein_g: number;
    carbs_g: number;
    fat_g: number;
    /** Null when the meal was logged as a total, without ingredients. */
    items: DigestMealItem[] | null;
}

export interface DigestDay {
    date: string;
    logged: boolean;
    meal_count: number;
    calories: number | null;
    /** Calorie status for the bar: on target, under, over, nothing logged, or
     * none when there is no calorie goal. */
    status: "on" | "under" | "over" | "nr" | "none";
    /** The day's credited active kcal, present only when above 0; the
     * status already counts it against the intake. */
    credit?: number;
    /** The day's own targets, present only when a weekday overrides that
     * goal; otherwise the period's goal holds for every day. */
    goal?: number | null;
    water_goal_ml?: number | null;
    water_ml: number | null;
    meals: { time: string; name: string; calories: number }[];
}

export interface DigestBestDay {
    date: string;
    met: number;
    of: number;
    calories: number;
    over: DigestMetric[];
    short: DigestMetric[];
}

export type DigestHighlight =
    | {
          code: "sugar_source";
          name: string;
          count: number;
          grams: number;
          share: number;
      }
    | { code: "streak"; days: number }
    | { code: "gaps"; days: number }
    | {
          code: "over_source";
          key: DigestMetric;
          days: number | null;
          name: string;
          /** Per occurrence, when every occurrence carried the same value;
           * null when they differ (estimates vary), and `total` then is the
           * only true figure. */
          each: number | null;
          total: number;
          count: number;
      }
    | {
          code: "short_source";
          key: DigestMetric;
          days: number | null;
          name: string;
          amount: number;
          calories: number;
      }
    | { code: "all_met" };

export interface DigestWeightPoint {
    value: number;
    date: string;
}

export interface DigestMeta {
    v: 1;
    period: DigestPeriod;
    mode: "day" | "range";
    start_date: string;
    end_date: string;
    /** Local "HH:MM" of the reading (today only). */
    as_of: string | null;
    days_in_range: number;
    logged_days: number;
    has_data: boolean;
    has_goals: boolean;
    /** Fewer than 60 % of the period's days logged (range view only). */
    sparse: boolean;
    drink_unit: DrinkUnit | null;
    weight_unit: WeightUnit;
    metrics: DigestMetricRow[];
    score: { met: number; of: number } | null;
    verdict: DigestVerdictPart[] | null;
    /** Goal metrics (calories and water aside) never recorded in the period. */
    not_recorded: DigestMetric[];
    /** Recorded on some but not all logged days (range view). */
    partial: { key: DigestMetric; days: number }[];
    groups: {
        over: DigestMetric[];
        near: DigestMetric[];
        togo: DigestMetric[];
        ok: DigestMetric[];
        mostly_met: { key: DigestMetric; met: number; rec: number }[];
        mixed: { key: DigestMetric; met: number; rec: number }[];
        mostly_missed: { key: DigestMetric; met: number; rec: number }[];
    };
    calories: {
        value: number | null;
        /** The calorie goal as set; never includes the credit. */
        goal: number | null;
        /** Credited active kcal, present only when above 0: the day's own,
         * or for a range the average over the logged days that record
         * calories (the sum of those days' own credit / their count). The
         * status and the day counts compare intake with goal + credit. */
        credit?: number;
        status: DigestStatus;
        met_days: number;
        over_days: number;
        under_days: number;
        /** The previous period's per-day average when it had 3+ logged days
         * (range view, not sparse), else null. */
        prev_avg: number | null;
        prev_days: number;
    };
    days: DigestDay[];
    trends: DigestTrends;
    water: {
        value_ml: number | null;
        goal_ml: number | null;
        met_days: number;
        rec_days: number;
    };
    weight: {
        unit: WeightUnit;
        goal: number | null;
        latest: DigestWeightPoint | null;
        /** Day view: the weigh-in before `latest`. Range view: the first one
         * in the period. */
        previous: DigestWeightPoint | null;
        count: number;
        /** Day view: `latest` is from the reported day itself. */
        on_day: boolean;
        /** The last weigh-in known when there is none to report. */
        last_known: DigestWeightPoint | null;
    };
    /** The reported day's meals (day view). */
    meals: DigestMeal[];
    /** Logging habits (range view, with data). */
    habits: {
        meals_per_day: number;
        times: { type: "breakfast" | "lunch" | "dinner"; time: string }[];
        top: { name: string; count: number; calories: number }[];
        best: DigestBestDay | null;
        tough: DigestBestDay | null;
    } | null;
    highlights: DigestHighlight[];
    /** Today only, with data: what remains of the day's goals. */
    rest: {
        kcal_left: number | null;
        kcal_over: number | null;
        water_left_ml: number | null;
        togo: { key: DigestMetric; amount: number }[];
        /** A food from the user's own log rich in the first target still to
         * go; null when nothing logged before fits. */
        food: {
            name: string;
            key: DigestMetric;
            amount: number;
            calories: number;
        } | null;
    } | null;
}

/** The output schema's averages / goals objects: every metric, nullable. */
export type DigestAverages = Record<DigestMetric, number | null>;
export type DigestGoals = Record<
    Exclude<DigestMetric, "trans_fat_g">,
    number | null
>;

export interface DigestStructured {
    period: DigestPeriod;
    start_date: string;
    end_date: string;
    days_in_range: number;
    logged_days: number;
    locale: string;
    averages: DigestAverages;
    goals: DigestGoals | null;
}

export interface DigestResult {
    structured: DigestStructured;
    meta: DigestMeta;
}

// ---------- the period ----------

const PERIOD_DAYS: Record<DigestPeriod, number> = {
    yesterday: 1,
    today: 1,
    last_7_days: 7,
    last_30_days: 30,
};

interface PeriodFrame {
    today: string;
    /** Local "HH:MM" of the reading. */
    asOfNow: string;
    isDay: boolean;
    isToday: boolean;
    /** Days in the period. */
    n: number;
    /** The period's days and the previous period's, oldest first. Indices are
     * days ago (0 = today). Ranges end yesterday. */
    curIdx: number[];
    prvIdx: number[];
    dateAt: (i: number) => string;
}

function periodFrame({ period, now, tz }: DigestInput): PeriodFrame {
    const today = dateInTz(now, tz);
    const isToday = period === "today";
    const isDay = period === "yesterday" || isToday;
    const n = PERIOD_DAYS[period];
    const curIdx = isDay
        ? [isToday ? 0 : 1]
        : Array.from({ length: n }, (_, j) => n - j);
    return {
        today,
        asOfNow: localClock(now.toISOString(), tz),
        isDay,
        isToday,
        n,
        curIdx,
        prvIdx: curIdx.map((i) => i + n),
        dateAt: (i) => shiftLocalDate(today, -i),
    };
}

// ---------- the log, by local day ----------

interface DayLog {
    /** The user's own log, for the "logged before" lookups. With alcohol
     * tracking off, a meal that carries alcohol is never offered as an
     * example. */
    history: Meal[];
    /** The day's last weigh-in, in the user's unit. */
    weightBy: Map<string, number>;
    /** One day `i` days ago, optionally only up to a local clock time. */
    dayAt: (i: number, cut?: string | null) => DayVals;
}

/** Rows by local day, leaving out those dated after today. Rows are cut by
 * local DAY, not by instant: a bare-date entry for today is anchored at local
 * noon, a placeholder for an unknown time, so cutting at `now` would hide it
 * from "today so far" until 12:00. Every other read path (summary,
 * get_meals_today) buckets by `dateInTz` alone; this matches them and drops
 * only rows dated after today (the importer accepts 48 h ahead). */
function bucketByDay<T extends { logged_at: string }>(
    rows: readonly T[],
    tz: string,
    today: string,
): Map<string, T[]> {
    const by = new Map<string, T[]>();
    for (const row of rows) {
        const d = dateInTz(row.logged_at, tz);
        if (d > today) continue;
        const list = by.get(d) ?? [];
        list.push(row);
        by.set(d, list);
    }
    return by;
}

function dayLog(input: DigestInput, frame: PeriodFrame): DayLog {
    const { tz, alcohol } = input;
    const { today, dateAt } = frame;
    // Bucket the window by local day once.
    const mealsBy = bucketByDay(input.meals, tz, today);
    for (const list of mealsBy.values())
        list.sort((a, b) => a.logged_at.localeCompare(b.logged_at));
    const waterBy = bucketByDay(input.water, tz, today);
    const weightBy = new Map<string, number>();
    const weightsSorted = [...input.weights]
        .filter((w) => dateInTz(w.logged_at, tz) <= today)
        .sort((a, b) => a.logged_at.localeCompare(b.logged_at));
    for (const w of weightsSorted)
        weightBy.set(
            dateInTz(w.logged_at, tz),
            fromGrams(w.weight_g, input.weightUnit),
        );

    const cutBefore = <T extends { logged_at: string }>(
        list: readonly T[],
        hhmm: string,
    ): T[] => list.filter((x) => localClock(x.logged_at, tz) <= hhmm);
    return {
        history: [...mealsBy.values()]
            .flat()
            .filter((m) => alcohol != null || !((m.alcohol_g ?? 0) > 0)),
        weightBy,
        dayAt: (i, cut = null) => {
            const date = dateAt(i);
            const ms = mealsBy.get(date) ?? [];
            const ws = waterBy.get(date) ?? [];
            return cut
                ? dayVals(date, cutBefore(ms, cut), cutBefore(ws, cut))
                : dayVals(date, ms, ws);
        },
    };
}

// ---------- goals and credited activity ----------

interface PeriodGoals {
    /** The period's goal per metric. */
    G: Record<DigestMetric, number | null>;
    /** In the user's unit. */
    weightGoal: number | null;
    /** Per-date targets of a goal some weekday overrides, else undefined. */
    targetOf: (k: DigestMetric) => GoalTarget | undefined;
    /** The goal a single day is judged against, credit aside. */
    goalAt: (k: DigestMetric, date: string) => number | null;
    // Credited activity (#270): each day's food is judged against the calorie
    // goal plus that day's own credit. The goal is never changed: rows,
    // meta.calories.goal and structuredContent carry it as set.
    creditOn: (date: string) => number;
    /** A day's calorie goal as set, and with its credit. */
    baseOn: (date: string) => number | null;
    goalOn: (date: string) => number;
}

function periodGoals(input: DigestInput, cur: readonly DayVals[]): PeriodGoals {
    const { goals } = input;
    const targetOf = (k: DigestMetric) => {
        const column = GOAL_COLUMN[k];
        return column && input.schedule?.target(column);
    };
    const G = {} as Record<DigestMetric, number | null>;
    for (const k of DIGEST_METRICS) {
        const on = targetOf(k);
        if (!on) {
            G[k] = goalOf(goals, k);
            continue;
        }
        // A goal some weekday overrides: each day has its own target, and the
        // period's is their mean over the days its average is taken over.
        const rec = recordedDays(cur, k);
        G[k] = averageTarget(
            (rec.length ? rec : cur).map((d) => d.date),
            on,
            GOAL_COLUMN[k]!,
        );
    }
    const target = targetOf("calories");
    const creditOn = (date: string) => input.credit?.get(date) ?? 0;
    const baseOn = (date: string) => (target ? target(date) : G.calories);
    return {
        G,
        weightGoal:
            goals?.target_weight_g != null
                ? fromGrams(goals.target_weight_g, input.weightUnit)
                : null,
        targetOf,
        goalAt: (k, date) => {
            const on = targetOf(k);
            if (!on) return G[k];
            const g = on(date);
            return isActiveGoal(GOAL_COLUMN[k]!, g) ? g : null;
        },
        creditOn,
        baseOn,
        goalOn: (date) => (baseOn(date) ?? 0) + creditOn(date),
    };
}

// ---------- the period's figures ----------

/** What every section of the digest is computed from. */
interface DigestContext extends PeriodFrame, DayLog, PeriodGoals {
    input: DigestInput;
    /** The metrics reported: alcohol only while it is tracked. */
    metrics: DigestMetric[];
    /** The period's days and the previous period's. */
    cur: DayVals[];
    prv: DayVals[];
    loggedDays: DayVals[];
    nLogged: number;
    /** Every meal of the period. */
    allMeals: Meal[];
    hasData: boolean;
    hasGoals: boolean;
    sparse: boolean;
    /** Aggregates of the period and of the previous one. */
    A: Record<DigestMetric, Agg>;
    AP: Record<DigestMetric, Agg>;
    calCredit: number;
    /** The calorie goal the period's intake is compared with: goal + credit. */
    calEff: number | null;
    rows: DigestMetricRow[];
    /** The calorie row. */
    cal: DigestMetricRow;
    /** Goal rows for the glance, the score and the verdict: calories and water
     * have their own blocks. */
    goalRows: DigestMetricRow[];
    /** The goal rows with something recorded. */
    scored: DigestMetricRow[];
}

function digestContext(input: DigestInput): DigestContext {
    const frame = periodFrame(input);
    const log = dayLog(input, frame);
    const { isDay, isToday, n } = frame;
    const metrics = DIGEST_METRICS.filter(
        (k) => k !== "alcohol_g" || input.alcohol != null,
    );
    const cur = frame.curIdx.map((i) => log.dayAt(i));
    // The previous day's "so far" cut for today: the same local clock time.
    const prv = frame.prvIdx.map((i) =>
        log.dayAt(i, isToday ? frame.asOfNow : null),
    );
    const goals = periodGoals(input, cur);
    const { G } = goals;

    const A = {} as Record<DigestMetric, Agg>;
    const AP = {} as Record<DigestMetric, Agg>;
    for (const k of metrics) {
        const goalOnDay =
            k === "calories"
                ? goals.goalOn
                : (date: string) => goals.goalAt(k, date);
        A[k] = aggregate(cur, k, G[k], goalOnDay);
        AP[k] = aggregate(prv, k, G[k], goalOnDay);
    }
    const loggedDays = cur.filter((d) => d.logged);
    const nLogged = loggedDays.length;
    const hasData = nLogged > 0;

    const calCredit = periodCredit(isDay, cur, goals.creditOn);
    const calEff = G.calories == null ? null : G.calories + calCredit;
    const rows = metrics.map((k) =>
        metricRow(k, A[k], G[k], k === "calories" ? calEff : G[k]),
    );
    const goalRows = rows.filter(
        (r) =>
            r.kind !== "none" && r.key !== "calories" && r.key !== "water_ml",
    );
    return {
        ...frame,
        ...log,
        ...goals,
        input,
        metrics,
        cur,
        prv,
        loggedDays,
        nLogged,
        allMeals: loggedDays.flatMap((d) => d.meals),
        hasData,
        hasGoals: metrics.some((k) => G[k] != null),
        sparse: !isDay && hasData && nLogged / n < 0.6,
        A,
        AP,
        calCredit,
        calEff,
        rows,
        cal: rows.find((r) => r.key === "calories")!,
        goalRows,
        scored: goalRows.filter((r) => r.status !== "nr"),
    };
}

/** The credit beside the calorie figure: the day's own, or for a range the
 * average over the days the calorie average is taken over (logged days that
 * record calories), like the intake it is set against. */
function periodCredit(
    isDay: boolean,
    cur: readonly DayVals[],
    creditOn: (date: string) => number,
): number {
    if (isDay) return creditOn(cur[0]!.date);
    const rec = recordedDays(cur, "calories");
    return rec.length
        ? rec.reduce((s, d) => s + creditOn(d.date), 0) / rec.length
        : 0;
}

/** `judged` is the goal the status compares with (calories: goal + credit). */
function metricRow(
    key: DigestMetric,
    a: Agg,
    g: number | null,
    judged: number | null,
): DigestMetricRow {
    return {
        key,
        kind: g == null ? "none" : KIND[key],
        value: rvn(key, a.t),
        goal: rvn(key, g),
        status: digestStatus(key, a.t, judged),
        recorded_days: a.rec,
        met_days: a.met,
        over_days: a.over,
    };
}

/** The share of its recorded days on which a metric met its goal. */
const metShare = (r: DigestMetricRow) => r.met_days / r.recorded_days;

const keysWithStatus = (
    rows: readonly DigestMetricRow[],
    status: DigestStatus,
) => rows.filter((r) => r.status === status).map((r) => r.key);

// ---------- trends ----------

type TrendKey = DigestMetric | "weight";

interface TrendCandidate extends DigestTrendCard {
    score: number;
    moving: boolean;
    mixedMove: boolean;
}

interface TrendWindow {
    /** What the card draws. */
    series: (number | null)[];
    ghost: (number | null)[] | null;
    /** The two stretches whose means are compared. */
    recent: (number | null)[];
    before: (number | null)[];
    /** Both stretches, oldest first, for the slope. */
    both: (number | null)[];
}

function trendSeries(
    ctx: DigestContext,
    key: TrendKey,
    idx: readonly number[],
): (number | null)[] {
    return idx.map((i) => {
        if (key === "weight") return ctx.weightBy.get(ctx.dateAt(i)) ?? null;
        if (i > DIGEST_HISTORY_DAYS) return null;
        const d = ctx.dayAt(i);
        if (key === "water_ml") return d.v.water_ml;
        return d.logged ? d.v[key] : null;
    });
}

function trendWindow(ctx: DigestContext, key: TrendKey): TrendWindow {
    const { isDay, n, curIdx } = ctx;
    const length = isDay ? 14 : n;
    const end = isDay ? curIdx[0]! : 1;
    const winIdx = Array.from({ length }, (_, j) => end + length - 1 - j);
    const series = trendSeries(ctx, key, winIdx);
    if (isDay) {
        const recent = trendSeries(ctx, key, [1, 2, 3, 4, 5, 6, 7]);
        const before = trendSeries(ctx, key, [8, 9, 10, 11, 12, 13, 14]);
        return {
            series,
            ghost: null,
            recent,
            before,
            both: [...before.slice().reverse(), ...recent.slice().reverse()],
        };
    }
    const ghost = trendSeries(
        ctx,
        key,
        winIdx.map((i) => i + n),
    );
    return {
        series,
        ghost,
        recent: series,
        before: ghost,
        both: [...ghost, ...series],
    };
}

/** How far a calorie average lies outside the 90–100 % zone of its goal. */
function zoneDistance(v: number, g: number): number {
    if (v > g) return v - g;
    return v < 0.9 * g ? 0.9 * g - v : 0;
}

/** Whether a move from `b` to `a` goes the goal's way; null when neither. */
function movesTowardGoal(
    key: TrendKey,
    a: number,
    b: number,
    g: number,
): boolean | null {
    if (key === "weight") return Math.abs(a - g) < Math.abs(b - g);
    const up = a - b > 0;
    switch (KIND[key]) {
        case "target":
            return up;
        case "limit":
            return !up;
        case "budget": {
            const da = zoneDistance(a, g);
            const db = zoneDistance(b, g);
            return da === db ? null : da < db;
        }
        case "none":
            return null;
    }
}

function trendGoal(ctx: DigestContext, key: TrendKey): number | null {
    if (key === "weight") return ctx.weightGoal;
    return ctx.targetOf(key) ? null : ctx.G[key];
}

/** The size of a move in units of the smallest one that counts. */
function relativeMove(
    ctx: DigestContext,
    key: TrendKey,
    a: number,
    b: number,
    g: number | null,
): number {
    const move = Math.abs(a - b);
    if (key === "weight")
        return move / (ctx.input.weightUnit === "lb" ? 0.66 : 0.3);
    return move / Math.max(g ?? 0, Math.abs(b), 1e-6) / 0.08;
}

function trendDir(moving: boolean, up: boolean, rel: number): DigestTrendDir {
    if (moving) return up ? "rising" : "falling";
    return rel >= 1 ? "no_clear" : "steady";
}

function trendTone(good: boolean | null): DigestTrendCard["tone"] {
    if (good === null) return "neutral";
    return good ? "good" : "bad";
}

/** The metric's trend card, or null with too few days on either side. */
function trendCandidate(
    ctx: DigestContext,
    key: TrendKey,
    w: TrendWindow,
): TrendCandidate | null {
    const a = mean(w.recent);
    const b = mean(w.before);
    const minN = key === "weight" ? 2 : 3;
    if (a == null || b == null) return null;
    if (count(w.recent) < minN || count(w.before) < minN) return null;

    const g = trendGoal(ctx, key);
    const rel = relativeMove(ctx, key, a, b, g);
    const moving = rel >= 1 && Math.sign(slope(w.both)) === Math.sign(a - b);
    const good =
        moving && g != null && !ctx.sparse
            ? movesTowardGoal(key, a, b, g)
            : null;
    const round = (x: number) => (key === "weight" ? r1(x) : rv(key, x));
    const roundOrNull = (x: number | null | undefined) =>
        x == null ? null : round(x);
    return {
        key,
        dir: trendDir(moving, a - b > 0, rel),
        tone: trendTone(good),
        a: round(a),
        b: round(b),
        day_value: ctx.isDay
            ? roundOrNull(w.series[w.series.length - 1])
            : null,
        series: w.series.map(roundOrNull),
        ghost: w.ghost ? w.ghost.map(roundOrNull) : null,
        goal: roundOrNull(g),
        score: moving ? rel + 10 : rel,
        moving,
        mixedMove: !moving && rel >= 1,
    };
}

/** The trend cards and lists, with the strongest move for the verdict. */
function digestTrends(ctx: DigestContext): {
    trends: DigestTrends;
    strongest: TrendCandidate | undefined;
} {
    // The calorie card (day view only) is a trend of intake against the goal
    // as set, not a verdict on a day, so it leaves the credit out (#270).
    const trendKeys: TrendKey[] = [
        ...ctx.metrics.filter(
            (k) => k !== "trans_fat_g" && (ctx.isDay || k !== "calories"),
        ),
        "weight",
    ];
    const cands: TrendCandidate[] = [];
    const few: TrendKey[] = [];
    for (const key of trendKeys) {
        const w = trendWindow(ctx, key);
        const cand = trendCandidate(ctx, key, w);
        if (cand) cands.push(cand);
        else if (count(w.series) > 0 || key !== "weight") few.push(key);
    }
    const always = (c: TrendCandidate) =>
        c.key === "calories" || c.key === "weight";
    const must = cands.filter(always);
    const others = cands
        .filter((c) => !always(c))
        .sort((x, y) => y.score - x.score);
    const picked = [...must, ...others.slice(0, 6 - must.length)];
    picked.sort(
        (x, y) => Number(y.moving) - Number(x.moving) || y.score - x.score,
    );
    const notShown = others.filter((c) => !picked.includes(c));
    return {
        trends: {
            cards: picked.map(
                ({ score: _s, moving: _m, mixedMove: _x, ...card }) => card,
            ),
            also: notShown
                .filter((c) => c.moving)
                .map((c) => ({
                    key: c.key,
                    dir: c.dir as "rising" | "falling",
                })),
            mixed: notShown.filter((c) => c.mixedMove).map((c) => c.key),
            steady: notShown
                .filter((c) => !c.moving && !c.mixedMove)
                .map((c) => c.key),
            few,
        },
        strongest: picked.find((c) => c.moving && c.key !== "calories"),
    };
}

// ---------- verdict and score ----------

type TrendPart = Extract<DigestVerdictPart, { c: "trend" }>;

function digestVerdict(
    ctx: DigestContext,
    strongest: TrendCandidate | undefined,
): DigestVerdictPart[] | null {
    if (!ctx.hasData || !ctx.hasGoals) return null;
    const trend: TrendPart | null = strongest
        ? {
              c: "trend",
              key: strongest.key,
              dir: strongest.dir as "rising" | "falling",
          }
        : null;
    const parts = ctx.isDay ? dayVerdict(ctx, trend) : rangeVerdict(ctx, trend);
    return parts.length ? parts : null;
}

function dayCalorieCode(ctx: DigestContext, value: number): CalorieVerdictCode {
    const { status } = ctx.cal;
    if (status === "over") return "cal_over";
    if (ctx.isToday) return "cal_on_track";
    if (status === "ok") return "cal_on_target";
    return value >= 0.85 * ctx.calEff! ? "cal_just_under" : "cal_under";
}

function dayVerdict(
    ctx: DigestContext,
    trend: TrendPart | null,
): DigestVerdictPart[] {
    const { cal, scored } = ctx;
    const parts: DigestVerdictPart[] = [];
    if (cal.goal != null && cal.value != null)
        parts.push({ c: dayCalorieCode(ctx, cal.value) });
    const over = keysWithStatus(scored, "over");
    const short = keysWithStatus(scored, "togo");
    if (over.length) parts.push({ c: "over", keys: over });
    if (short.length) parts.push({ c: "short", keys: short });
    if (!over.length && !short.length && scored.length)
        parts.push({ c: "all_met" });
    if (trend && parts.length < 3) parts.push(trend);
    return parts;
}

function rangeCalorieCode(a: Agg): CalorieVerdictCode {
    const cs = a.met / a.rec;
    const co = a.over / a.rec;
    const cu = 1 - cs - co;
    if (cs >= 0.7) return "cal_mostly_on_target";
    if (co > 0.5) return "cal_over_most";
    return cu > 0.5 ? "cal_under_most" : "cal_some";
}

function rangeVerdict(
    ctx: DigestContext,
    trend: TrendPart | null,
): DigestVerdictPart[] {
    const { scored, sparse, A } = ctx;
    const parts: DigestVerdictPart[] = [];
    if (sparse) parts.push({ c: "logged", n: ctx.nLogged, of: ctx.n });
    if (ctx.cal.goal != null && A.calories.rec)
        parts.push({ c: rangeCalorieCode(A.calories) });
    const miss = scored
        .filter((r) => r.recorded_days && metShare(r) < 0.3)
        .sort((x, y) => metShare(x) - metShare(y));
    for (const r of miss.slice(0, sparse ? 1 : 2))
        parts.push({
            c: "miss",
            key: r.key,
            kind: r.kind === "target" ? "target" : "limit",
        });
    if (!miss.length && scored.length) parts.push({ c: "no_miss" });
    if (trend && parts.length < 3 && !miss.some((r) => r.key === trend.key))
        parts.push(trend);
    return parts;
}

function goalGroups({ isDay, scored }: DigestContext): DigestMeta["groups"] {
    const dayKeys = (status: DigestStatus) =>
        isDay ? keysWithStatus(scored, status) : [];
    const byShare = isDay
        ? []
        : scored
              .filter((r) => r.recorded_days > 0)
              .sort((x, y) => metShare(y) - metShare(x));
    const rangeItems = (fits: (share: number) => boolean) =>
        byShare
            .filter((r) => fits(metShare(r)))
            .map((r) => ({
                key: r.key,
                met: r.met_days,
                rec: r.recorded_days,
            }));
    return {
        over: dayKeys("over"),
        near: dayKeys("near"),
        togo: dayKeys("togo"),
        ok: dayKeys("ok"),
        mostly_met: rangeItems((sh) => sh >= 0.7),
        mixed: rangeItems((sh) => sh >= 0.3 && sh < 0.7),
        mostly_missed: rangeItems((sh) => sh < 0.3),
    };
}

function digestScore(
    ctx: DigestContext,
    groups: DigestMeta["groups"],
): DigestMeta["score"] {
    const of = ctx.scored.length;
    if (!ctx.hasGoals || !ctx.hasData || !of) return null;
    return ctx.isDay
        ? { met: groups.ok.length + groups.near.length, of }
        : { met: groups.mostly_met.length, of };
}

function partlyRecorded(ctx: DigestContext): DigestMeta["partial"] {
    if (ctx.isDay) return [];
    return ctx.rows
        .filter(
            (r) =>
                r.key !== "calories" &&
                r.key !== "water_ml" &&
                r.status !== "nr" &&
                r.recorded_days > 0 &&
                r.recorded_days < ctx.nLogged,
        )
        .map((r) => ({ key: r.key, days: r.recorded_days }));
}

// ---------- calories ----------

function calorieBlock(ctx: DigestContext): DigestMeta["calories"] {
    const { cal, nLogged } = ctx;
    const { met, over } = ctx.A.calories;
    const credit = r0(ctx.calCredit);
    const prevLogged = ctx.prv.filter((d) => d.logged).length;
    const prevAvg = ctx.AP.calories.t;
    return {
        value: cal.value,
        goal: cal.goal,
        ...(credit > 0 ? { credit } : {}),
        status: cal.status,
        met_days: met,
        over_days: over,
        under_days:
            ctx.G.calories == null ? 0 : Math.max(nLogged - met - over, 0),
        prev_avg:
            !ctx.isDay && prevAvg != null && !ctx.sparse && prevLogged >= 3
                ? r0(prevAvg)
                : null,
        prev_days: prevLogged,
    };
}

function dayCalorieStatus(
    ctx: DigestContext,
    date: string,
    kc: number | null,
): DigestDay["status"] {
    if (kc == null) return "nr";
    if (ctx.baseOn(date) == null) return "none";
    const goal = ctx.goalOn(date);
    if (kc > goal + 0.5) return "over";
    return digestMet("calories", kc, goal) ? "on" : "under";
}

function rangeDay(ctx: DigestContext, d: DayVals): DigestDay {
    const kc = d.logged ? d.v.calories : null;
    const credit = ctx.creditOn(d.date);
    const target = ctx.targetOf("calories");
    return {
        date: d.date,
        logged: d.logged,
        meal_count: d.meals.length,
        calories: rvn("calories", kc),
        status: dayCalorieStatus(ctx, d.date, kc),
        ...(target ? { goal: target(d.date) } : {}),
        ...(credit > 0 ? { credit } : {}),
        water_ml: rvn("water_ml", d.v.water_ml),
        ...(ctx.targetOf("water_ml")
            ? { water_goal_ml: ctx.goalAt("water_ml", d.date) }
            : {}),
        meals: d.meals.slice(0, DIGEST_MEALS_PER_DAY).map((m) => ({
            time: localClock(m.logged_at, ctx.input.tz),
            name: clip(lineDescription(m)),
            calories: r0(m.calories ?? 0),
        })),
    };
}

// ---------- water ----------

function waterBlock({ A, G }: DigestContext): DigestMeta["water"] {
    return {
        value_ml: rvn("water_ml", A.water_ml.t),
        goal_ml: rvn("water_ml", G.water_ml),
        met_days: A.water_ml.met,
        rec_days: A.water_ml.rec,
    };
}

// ---------- weight ----------

function weightAt(ctx: DigestContext, i: number): DigestWeightPoint | null {
    const date = ctx.dateAt(i);
    const value = ctx.weightBy.get(date);
    return value != null ? { value, date } : null;
}

function lastWeightOnOrBefore(
    ctx: DigestContext,
    i: number,
): DigestWeightPoint | null {
    for (let j = i; j <= DIGEST_HISTORY_DAYS; j++) {
        const point = weightAt(ctx, j);
        if (point) return point;
    }
    return null;
}

function weightBlock(ctx: DigestContext): DigestMeta["weight"] {
    const { input, curIdx, dateAt } = ctx;
    const overall: DigestWeightPoint | null = input.latestWeight
        ? {
              value: fromGrams(input.latestWeight.weight_g, input.weightUnit),
              date: dateInTz(input.latestWeight.logged_at, input.tz),
          }
        : null;
    const base: DigestMeta["weight"] = {
        unit: input.weightUnit,
        goal: ctx.weightGoal,
        latest: null,
        previous: null,
        count: 0,
        on_day: false,
        last_known: null,
    };
    // The period's last day.
    const end = curIdx[curIdx.length - 1]!;
    const recent = ctx.isDay ? dayWeight(ctx, end) : rangeWeight(ctx);
    if (recent) return { ...base, ...recent };
    return {
        ...base,
        last_known:
            lastWeightOnOrBefore(ctx, end) ??
            (overall && overall.date <= dateAt(end) ? overall : null),
    };
}

/** The last weigh-in of the 7 days up to the reported one, or null. */
function dayWeight(
    ctx: DigestContext,
    i: number,
): Partial<DigestMeta["weight"]> | null {
    const latest = lastWeightOnOrBefore(ctx, i);
    if (!latest) return null;
    const ago = daysBetween(latest.date, ctx.dateAt(i));
    if (ago > 7) return null;
    return {
        latest,
        previous: lastWeightOnOrBefore(
            ctx,
            daysBetween(latest.date, ctx.today) + 1,
        ),
        count: 1,
        on_day: ago === 0,
    };
}

/** The first and last weigh-ins of the period, or null without any. */
function rangeWeight(ctx: DigestContext): Partial<DigestMeta["weight"]> | null {
    const pts = ctx.curIdx
        .map((i) => weightAt(ctx, i))
        .filter((p): p is DigestWeightPoint => p != null);
    if (!pts.length) return null;
    return {
        latest: pts[pts.length - 1]!,
        previous: pts.length > 1 ? pts[0]! : null,
        count: pts.length,
    };
}

// ---------- meals (day view) ----------

function digestMeal(input: DigestInput, m: Meal): DigestMeal {
    const its = lineItems(m, input.items.get(m.id));
    return {
        time: localClock(m.logged_at, input.tz),
        meal_type: m.meal_type,
        name: clip(lineDescription(m)),
        calories: r0(m.calories ?? 0),
        protein_g: r1(m.protein_g ?? 0),
        carbs_g: r1(m.carbs_g ?? 0),
        fat_g: r1(m.fat_g ?? 0),
        items:
            its && its.length
                ? its.slice(0, DIGEST_ITEMS_PER_MEAL).map((it) => ({
                      name: clip(it.name),
                      amount: it.amount,
                      unit: it.unit,
                      calories: rvn("calories", it.calories),
                  }))
                : null,
    };
}

// ---------- habits (range view) ----------

type Habits = NonNullable<DigestMeta["habits"]>;

function digestHabits(ctx: DigestContext): Habits | null {
    if (ctx.isDay || !ctx.hasData) return null;
    return {
        meals_per_day: r1(ctx.allMeals.length / ctx.nLogged),
        times: usualTimes(ctx.allMeals, ctx.input.tz),
        top: topFoods(ctx.allMeals),
        ...bestAndToughDay(ctx),
    };
}

/** The median time of each main meal, to the nearest 5 minutes. */
function usualTimes(meals: readonly Meal[], tz: string): Habits["times"] {
    const minutes = (m: Meal) => {
        const t = localClock(m.logged_at, tz);
        return Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
    };
    const fmtMin = (x: number) => {
        const r = Math.round(x / 5) * 5;
        const h = Math.floor(r / 60) % 24;
        return `${String(h).padStart(2, "0")}:${String(r % 60).padStart(2, "0")}`;
    };
    return (["breakfast", "lunch", "dinner"] as const).flatMap((type) => {
        const ts = meals
            .filter((m) => (m.meal_type ?? "").toLowerCase() === type)
            .map(minutes)
            .sort((a, b) => a - b);
        return ts.length
            ? [{ type, time: fmtMin(ts[Math.floor(ts.length / 2)]!) }]
            : [];
    });
}

/** The three foods that brought the most calories. */
function topFoods(meals: readonly Meal[]): Habits["top"] {
    const byName = new Map<
        string,
        { name: string; count: number; calories: number }
    >();
    for (const m of meals) {
        const k = nameKey(m.description);
        const e = byName.get(k) ?? {
            name: clip(lineDescription(m)),
            count: 0,
            calories: 0,
        };
        e.count += 1;
        e.calories += m.calories ?? 0;
        byName.set(k, e);
    }
    return [...byName.values()]
        .sort((a, b) => b.calories - a.calories)
        .slice(0, 3)
        .map((x) => ({ ...x, calories: r0(x.calories) }));
}

interface ScoredDay {
    d: DayVals;
    /** Goals met, of those recorded that day. */
    s: number;
    of: number;
}

/** Best / toughest day: the glance's goals, calories and water aside. Both
 * null on sparse logs or when the two days are less than 2 goals apart. */
function bestAndToughDay(ctx: DigestContext): Pick<Habits, "best" | "tough"> {
    const { goalAt, goalOn } = ctx;
    const hasCalGoal = ctx.G.calories != null;
    const dayGoals = ctx.goalRows.map((r) => r.key);
    const scoredDays = ctx.loggedDays
        .map((d): ScoredDay => {
            const rs = dayGoals.filter((k) => d.v[k] != null);
            const met = rs.filter((k) =>
                digestMet(k, d.v[k]!, goalAt(k, d.date)!),
            );
            return { d, s: met.length, of: rs.length };
        })
        .filter((x) => x.of > 0);
    const kc = (d: DayVals) => d.v.calories ?? 0;
    // Calories against each day's goal + its own credit.
    const calGap = (d: DayVals) => kc(d) - goalOn(d.date);
    const best = scoredDays
        .filter((x) => !hasCalGoal || kc(x.d) >= 0.85 * goalOn(x.d.date))
        .sort(
            (a, b) =>
                b.s / b.of - a.s / a.of ||
                (hasCalGoal
                    ? Math.abs(calGap(a.d)) - Math.abs(calGap(b.d))
                    : 0),
        )[0];
    const tough = scoredDays.slice().sort(
        (a, b) =>
            a.s / a.of - b.s / b.of ||
            // Ties go to the day furthest over its own goal + credit;
            // with no credit (one goal for all) that is the most eaten.
            (hasCalGoal ? calGap(b.d) - calGap(a.d) : kc(b.d) - kc(a.d)),
    )[0];
    if (ctx.sparse || !best || !tough) return { best: null, tough: null };
    if (best.d === tough.d || best.s - tough.s < 2)
        return { best: null, tough: null };
    return {
        best: goalDay(ctx, dayGoals, best),
        tough: goalDay(ctx, dayGoals, tough),
    };
}

/** One day with the goals it went over or fell short of. */
function goalDay(
    ctx: DigestContext,
    dayGoals: readonly DigestMetric[],
    { d, s, of }: ScoredDay,
): DigestBestDay {
    const recorded = dayGoals.filter((k) => d.v[k] != null);
    const goal = (k: DigestMetric) => ctx.goalAt(k, d.date)!;
    return {
        date: d.date,
        met: s,
        of,
        calories: r0(d.v.calories ?? 0),
        over: recorded.filter(
            (k) => KIND[k] !== "target" && d.v[k]! > goal(k) + EPS[UNIT[k]],
        ),
        short: recorded.filter(
            (k) => KIND[k] === "target" && d.v[k]! < goal(k) - EPS[UNIT[k]],
        ),
    };
}

// ---------- highlights ----------

function digestHighlights(ctx: DigestContext): DigestHighlight[] {
    if (!ctx.hasData) return [];
    const { isDay, n, nLogged, scored } = ctx;
    const highlights: DigestHighlight[] = [];
    const sugar = sugarSource(ctx.allMeals);
    if (sugar) highlights.push(sugar.highlight);
    if (!ctx.hasGoals) return highlights;

    const streak = calorieStreak(ctx);
    if (streak >= 3) highlights.push({ code: "streak", days: streak });
    else if (!isDay && nLogged < n && !ctx.sparse)
        highlights.push({ code: "gaps", days: n - nLogged });

    const source = missSource(ctx, sugar?.food ?? null);
    // "Nothing missed" only when nothing is over or short at all (a target
    // still to go today is not a miss, but it is not met either).
    const anyOpen = scored.some((r) =>
        isDay ? r.status === "over" || r.status === "togo" : oftenMissed(r),
    );
    if (source) highlights.push(source);
    else if (!anyOpen && scored.length) highlights.push({ code: "all_met" });
    return highlights;
}

/** The food that brought the most sugar, by name key, when several did. */
function sugarSource(
    meals: readonly Meal[],
): { food: string; highlight: DigestHighlight } | null {
    const sugarBy = new Map<string, { name: string; v: number; c: number }>();
    let sugarTot = 0;
    for (const m of meals) {
        const v = m.sugar_g ?? 0;
        sugarTot += v;
        if (v > 0) {
            const k = nameKey(m.description);
            const e = sugarBy.get(k) ?? {
                name: clip(lineDescription(m)),
                v: 0,
                c: 0,
            };
            e.v += v;
            e.c += 1;
            sugarBy.set(k, e);
        }
    }
    if (!(sugarTot > 0 && sugarBy.size > 1)) return null;
    const [food, top] = [...sugarBy.entries()].sort(
        (a, b) => b[1].v - a[1].v,
    )[0]!;
    return {
        food,
        highlight: {
            code: "sugar_source",
            name: top.name,
            count: top.c,
            grams: r1(top.v),
            share: Math.round((top.v / sugarTot) * 100),
        },
    };
}

/** Calorie-zone streak up to the reported day (yesterday for today), each day
 * against its goal + its own credit. */
function calorieStreak(ctx: DigestContext): number {
    if (ctx.G.calories == null) return 0;
    const inZone = (d: DayVals) =>
        d.logged &&
        (ctx.baseOn(d.date) ?? 0) > 0 &&
        digestMet("calories", d.v.calories ?? 0, ctx.goalOn(d.date));
    // Every period's streak ends yesterday.
    let streak = 0;
    while (streak < DIGEST_HISTORY_DAYS && inZone(ctx.dayAt(streak + 1)))
        streak++;
    return streak;
}

/** Range view: a goal met on fewer than 70 % of its recorded days. */
const oftenMissed = (r: DigestMetricRow) =>
    r.recorded_days > 0 && metShare(r) < 0.7;

/** The missed goals, worst first. */
function missedGoals({
    isDay,
    isToday,
    scored,
}: DigestContext): DigestMetricRow[] {
    if (!isDay)
        return scored
            .filter(oftenMissed)
            .sort((a, b) => metShare(a) - metShare(b));
    const missBy = (r: DigestMetricRow) =>
        Math.abs(r.value! - r.goal!) / (r.goal || 1);
    return scored
        .filter((r) => r.status === "over" || (r.status === "togo" && !isToday))
        .sort(
            (a, b) =>
                Number(b.status === "over") - Number(a.status === "over") ||
                missBy(b) - missBy(a),
        );
}

/** The food behind the worst missed goal that has one to name. */
function missSource(
    ctx: DigestContext,
    sugarFood: string | null,
): DigestHighlight | null {
    for (const w of missedGoals(ctx)) {
        const source =
            w.kind === "target"
                ? shortSource(ctx, w)
                : overSource(ctx, w, sugarFood);
        if (source) return source;
    }
    return null;
}

/** The food that brought the most of a limit gone over; null when there is
 * none or the sugar highlight already names it. */
function overSource(
    ctx: DigestContext,
    w: DigestMetricRow,
    sugarFood: string | null,
): DigestHighlight | null {
    const by = new Map<
        string,
        { name: string; v: number; c: number; one: number; same: boolean }
    >();
    for (const m of ctx.allMeals) {
        const v = metricValue(m, w.key);
        if (!v) continue;
        const k = nameKey(m.description);
        const e = by.get(k) ?? {
            name: clip(lineDescription(m)),
            v: 0,
            c: 0,
            one: v,
            same: true,
        };
        if (v !== e.one) e.same = false;
        e.v += v;
        e.c += 1;
        by.set(k, e);
    }
    const top = [...by.entries()].sort((a, b) => b[1].v - a[1].v)[0];
    if (!top || (w.key === "sugar_g" && top[0] === sugarFood)) return null;
    return {
        code: "over_source",
        key: w.key,
        days: ctx.isDay ? null : w.over_days,
        name: top[1].name,
        each: top[1].same ? rv(w.key, top[1].one) : null,
        total: rv(w.key, top[1].v),
        count: top[1].c,
    };
}

/** A logged food rich in a target that fell short, or null. */
function shortSource(
    ctx: DigestContext,
    w: DigestMetricRow,
): DigestHighlight | null {
    const fd = richestLogged(
        ctx.history,
        w.key,
        Infinity,
        [],
        0.1 * (w.goal ?? 0),
    );
    if (!fd) return null;
    return {
        code: "short_source",
        key: w.key,
        days: ctx.isDay ? null : w.recorded_days - w.met_days,
        name: fd.name,
        amount: rv(w.key, fd.amount),
        calories: r0(fd.calories),
    };
}

// ---------- rest of today ----------

type Rest = NonNullable<DigestMeta["rest"]>;

function restOfToday(ctx: DigestContext): Rest | null {
    if (!ctx.isToday || !ctx.hasData || !ctx.hasGoals) return null;
    const { kcalLeft, kcalOver } = caloriesLeft(ctx);
    const wr = ctx.rows.find((r) => r.key === "water_ml")!;
    const drunk = wr.value ?? 0;
    const togo = ctx.scored
        .filter((r) => r.status === "togo" && r.kind === "target")
        .map((r) => ({
            key: r.key,
            amount: rv(r.key, r.goal! - r.value!),
        }));
    return {
        kcal_left: kcalLeft,
        kcal_over: kcalOver,
        water_left_ml:
            wr.goal != null && drunk < wr.goal ? r0(wr.goal - drunk) : null,
        togo,
        food: kcalOver == null ? fittingFood(ctx, togo, kcalLeft) : null,
    };
}

/** What is left of the goal + today's credit (an integer), so the food budget
 * follows it too. */
function caloriesLeft({ cal, calCredit }: DigestContext): {
    kcalLeft: number | null;
    kcalOver: number | null;
} {
    if (cal.goal == null) return { kcalLeft: null, kcalOver: null };
    const calV = cal.value ?? 0;
    const calTo = cal.goal + calCredit;
    return {
        kcalLeft: calV <= calTo ? r0(calTo - calV) : null,
        kcalOver: calV > calTo + 0.5 ? r0(calV - calTo) : null,
    };
}

/** A food from the user's own log, richest in the first target still to go,
 * that fits what is left of the calories and of every limit already near or
 * over. */
function fittingFood(
    ctx: DigestContext,
    togo: Rest["togo"],
    kcalLeft: number | null,
): Rest["food"] {
    const want = togo.find((t) => t.key === "protein_g" || t.key === "fiber_g");
    if (!want) return null;
    const tight = ctx.scored.filter(
        (r) =>
            r.kind === "limit" && (r.status === "over" || r.status === "near"),
    );
    const room = tight.map((r) => ({
        key: r.key,
        room:
            r.status === "over"
                ? 0.1 * r.goal!
                : Math.max(r.goal! - r.value!, 0),
    }));
    const fd = richestLogged(
        ctx.history,
        want.key,
        kcalLeft == null ? Infinity : kcalLeft * 1.05,
        room,
        0.15 * want.amount,
    );
    if (!fd) return null;
    return {
        name: fd.name,
        key: want.key,
        amount: rv(want.key, fd.amount),
        calories: r0(fd.calories),
    };
}

// ---------- structured content ----------

function structuredAverages({ input, A }: DigestContext): DigestAverages {
    const averages = {} as DigestAverages;
    for (const k of DIGEST_METRICS) {
        averages[k] =
            k === "alcohol_g" && input.alcohol == null
                ? null
                : rvn(k, A[k]?.t ?? null);
    }
    return averages;
}

function structuredGoals(ctx: DigestContext): DigestGoals | null {
    const { goals, alcohol } = ctx.input;
    if (!goals) return null;
    const out = {} as DigestGoals;
    for (const k of DIGEST_METRICS) {
        if (k === "trans_fat_g") continue;
        if (k === "alcohol_g" && alcohol == null) {
            out[k] = null;
            continue;
        }
        // structuredContent keeps a range's defaults; the meta carries the
        // means.
        const asSet = !ctx.isDay && ctx.targetOf(k);
        out[k] = rvn(k, asSet ? goalOf(goals, k) : ctx.G[k]);
    }
    return out;
}

// ---------- the computation ----------

export function computeDigest(input: DigestInput): DigestResult {
    const ctx = digestContext(input);
    const { period } = input;
    const { isDay, n, nLogged, curIdx, dateAt } = ctx;
    const { trends, strongest } = digestTrends(ctx);
    const groups = goalGroups(ctx);
    const startDate = dateAt(curIdx[0]!);
    const endDate = dateAt(curIdx[curIdx.length - 1]!);

    const meta: DigestMeta = {
        v: 1,
        period,
        mode: isDay ? "day" : "range",
        start_date: startDate,
        end_date: endDate,
        as_of: ctx.isToday ? ctx.asOfNow : null,
        days_in_range: n,
        logged_days: nLogged,
        has_data: ctx.hasData,
        has_goals: ctx.hasGoals,
        sparse: ctx.sparse,
        drink_unit: input.alcohol,
        weight_unit: input.weightUnit,
        metrics: ctx.rows,
        score: digestScore(ctx, groups),
        verdict: digestVerdict(ctx, strongest),
        not_recorded: ctx.hasData ? keysWithStatus(ctx.goalRows, "nr") : [],
        partial: partlyRecorded(ctx),
        groups,
        calories: calorieBlock(ctx),
        days: isDay ? [] : ctx.cur.map((d) => rangeDay(ctx, d)),
        trends,
        water: waterBlock(ctx),
        weight: weightBlock(ctx),
        meals: isDay
            ? ctx.cur[0]!.meals.slice(0, DIGEST_MEALS_PER_DAY).map((m) =>
                  digestMeal(input, m),
              )
            : [],
        habits: digestHabits(ctx),
        highlights: digestHighlights(ctx).slice(0, 3),
        rest: restOfToday(ctx),
    };
    return {
        structured: {
            period,
            start_date: startDate,
            end_date: endDate,
            days_in_range: n,
            logged_days: nLogged,
            locale: input.locale,
            averages: structuredAverages(ctx),
            goals: structuredGoals(ctx),
        },
        meta,
    };
}

/** The logged meal (by name, from the user's own history) richest in `key`
 * per calorie, carrying at least `minAmount` of it, within `maxKcal` and
 * within every `room` left on a tight limit. Null when nothing logged qualifies — the digest never names a food
 * the user has not logged. */
function richestLogged(
    history: readonly Meal[],
    key: DigestMetric,
    maxKcal: number,
    room: readonly { key: DigestMetric; room: number }[],
    minAmount: number,
): { name: string; amount: number; calories: number } | null {
    const seen = new Set<string>();
    let best: {
        name: string;
        amount: number;
        calories: number;
        s: number;
    } | null = null;
    for (const m of history) {
        const k = nameKey(m.description);
        if (seen.has(k)) continue;
        const v = metricValue(m, key) ?? 0;
        const kc = m.calories ?? 0;
        if (v <= 0 || v < minAmount || kc <= 0 || kc > maxKcal) continue;
        if (room.some((r) => (metricValue(m, r.key) ?? 0) > r.room)) continue;
        seen.add(k);
        const s = v / (kc + 40);
        if (!best || s > best.s)
            best = {
                name: clip(lineDescription(m)),
                amount: v,
                calories: kc,
                s,
            };
    }
    return best
        ? { name: best.name, amount: best.amount, calories: best.calories }
        : null;
}

// ---------- model-facing text ----------

const TEXT_LABEL: Record<DigestMetric, string> = {
    calories: "Calories",
    protein_g: "Protein",
    carbs_g: "Carbs",
    fat_g: "Fat",
    fiber_g: "Fiber",
    sugar_g: "Sugar",
    added_sugar_g: "Added sugar",
    saturated_fat_g: "Saturated fat",
    trans_fat_g: "Trans fat",
    sodium_mg: "Sodium",
    caffeine_mg: "Caffeine",
    alcohol_g: "Alcohol",
    water_ml: "Water",
};
const TEXT_UNIT: Record<Unit, string> = {
    kcal: " kcal",
    g: " g",
    mg: " mg",
    ml: " ml",
};
const STATUS_TEXT: Record<DigestStatus, string> = {
    over: "over",
    near: "near the limit",
    togo: "under",
    ok: "met",
    nr: "not recorded",
    none: "",
};

/** The model-facing content: a compact factual summary of the same figures
 * the widget draws. Describes only. */
export function digestText(r: DigestResult): string {
    const m = r.meta;
    const head = textHeading(m);
    const range = m.mode === "range";
    if (!m.has_data) {
        const lines = [`${head}: nothing logged.`];
        if (m.water.value_ml != null)
            lines.push(
                `Water: ${m.water.value_ml} ml${range ? " a day" : ""}.`,
            );
        return lines.join("\n");
    }
    const lines = [`${head}.`];
    if (range)
        lines.push(
            "Figures are per day a day (average over the logged days that record it).",
        );
    for (const row of m.metrics) {
        if (row.value == null && row.goal == null) continue;
        lines.push(metricLine(m, row));
    }
    if (!m.has_goals) lines.push("No goals are set.");
    if (m.weight.latest) lines.push(weightLine(m.weight, m.weight.latest));
    if (m.mode === "day") lines.push(`Meals logged: ${m.meals.length}.`);
    return lines.join("\n");
}

function weightLine(
    { goal, unit }: DigestMeta["weight"],
    latest: DigestWeightPoint,
): string {
    return `Weight: ${latest.value} ${unit} on ${latest.date}${goal != null ? ` (target ${goal} ${unit})` : ""}.`;
}

function textHeading(m: DigestMeta): string {
    if (m.mode === "day")
        return `Nutrition digest for ${m.start_date}${m.as_of ? ` (today, as of ${m.as_of})` : ""}`;
    return `Nutrition digest for ${m.start_date} to ${m.end_date} (${m.days_in_range} days, ${m.logged_days} logged)`;
}

const GOAL_WORD: Record<DigestKind, string> = {
    budget: "goal",
    target: "target",
    limit: "limit",
    none: "target",
};

function metricLine(m: DigestMeta, row: DigestMetricRow): string {
    const u = TEXT_UNIT[UNIT[row.key]];
    const value = row.value == null ? "not recorded" : `${row.value}${u}`;
    const goal =
        row.goal == null ? "" : ` / ${GOAL_WORD[row.kind]} ${row.goal}${u}`;
    return `- ${TEXT_LABEL[row.key]}: ${value}${goal}${creditText(m, row)}${statusText(m, row)}`;
}

/** The credit counted against intake, beside the goal as set. */
function creditText(m: DigestMeta, row: DigestMetricRow): string {
    const { credit } = m.calories;
    if (row.key !== "calories" || row.goal == null || !credit) return "";
    return ` + ${credit} kcal credited activity${m.mode === "range" ? " (averaged over the logged days)" : ""}`;
}

function statusText(m: DigestMeta, row: DigestMetricRow): string {
    if (row.goal == null || row.value == null) return "";
    if (m.mode === "range")
        return ` (met on ${row.met_days} of ${row.recorded_days} days)`;
    return ` (${STATUS_TEXT[row.status]})`;
}
