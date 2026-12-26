/**
 * The nutrients a user can pin under the calorie gauge of the meal-logged
 * widget (set_widget_display's `pinned_metrics`, profiles.pinned_metrics).
 *
 * Each name maps to the payload field the widget knows the nutrient by (`key`
 * in NV_DEFS, public/widgets/src/shared/nutrients.js); pinned-metrics.test.ts
 * holds the two lists equal. Calories is not here: it is the gauge itself.
 */
export const PINNED_METRIC_KEYS = {
    protein: "protein_g",
    carbs: "carbs_g",
    fat: "fat_g",
    sugar: "sugar_g",
    added_sugar: "added_sugar_g",
    saturated_fat: "saturated_fat_g",
    trans_fat: "trans_fat_g",
    sodium: "sodium_mg",
    fiber: "fiber_g",
    caffeine: "caffeine_mg",
    alcohol: "alcohol_g",
    water: "water_ml",
} as const;

export type PinnedMetric = keyof typeof PINNED_METRIC_KEYS;

export const PINNED_METRICS = Object.keys(PINNED_METRIC_KEYS) as [
    PinnedMetric,
    ...PinnedMetric[],
];

/** Three cards already fill a phone screen beside the gauge. */
export const MAX_PINNED_METRICS = 3;

/**
 * Known names only, each once, in the given order, at most the maximum. The
 * column is free-form text to the client, so anything unrecognised (or a
 * database without the column) degrades to "not pinned".
 */
export function parsePinnedMetrics(value: unknown): PinnedMetric[] {
    if (!Array.isArray(value)) return [];
    const known = value.filter(
        (v): v is PinnedMetric =>
            typeof v === "string" && Object.hasOwn(PINNED_METRIC_KEYS, v),
    );
    return [...new Set(known)].slice(0, MAX_PINNED_METRICS);
}

/** "added_sugar" → "added sugar", for tool text. */
export function pinnedMetricNames(metrics: readonly PinnedMetric[]): string {
    return metrics.map((m) => m.replaceAll("_", " ")).join(", ");
}
