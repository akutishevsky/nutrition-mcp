// The per-date targets of the goals some weekday overrides, from the result's
// _meta (GOAL_TARGETS_META_KEY and CALORIE_TARGETS_META_KEY in src/widgets.ts).
// Without them (no overrides, or a host that drops _meta) every date reads as
// "no target of its own" and a template keeps the single default goal.
const GOAL_TARGETS_META_KEY = "nutrition-mcp.com/goal-targets";
const CALORIE_TARGETS_META_KEY = "nutrition-mcp.com/calorie-targets";

// Goals that are limits: 0 is a real one. For the rest 0 means no target.
const GT_LIMITS = [
    "saturated_fat_g",
    "sugar_g",
    "added_sugar_g",
    "alcohol_g",
    "caffeine_mg",
    "sodium_mg",
];

// { has(key), on(key, date), mean(key, dates) }, keyed by nutrient ("carbs_g",
// "calories"). `mean` is null unless every date has a target.
function goalTargets(meta) {
    const daysOf = (key) => {
        const p = meta && typeof meta === "object" ? meta[key] : null;
        return p && p.v === 1 && p.days && typeof p.days === "object"
            ? p.days
            : null;
    };
    const kcal = daysOf(CALORIE_TARGETS_META_KEY);
    const rest = daysOf(GOAL_TARGETS_META_KEY);
    const raw = (key, date) =>
        key === "calories"
            ? kcal
                ? kcal[date]
                : undefined
            : rest && rest[date]
              ? rest[date][key]
              : undefined;
    const on = (key, date) => {
        const v = raw(key, date);
        if (typeof v !== "number" || !Number.isFinite(v)) return null;
        return v > 0 || (v === 0 && GT_LIMITS.includes(key)) ? v : null;
    };
    return {
        has: (key) =>
            key === "calories"
                ? kcal != null
                : rest != null &&
                  Object.values(rest).some((d) => d && d[key] !== undefined),
        on,
        mean: (key, dates) => {
            const vals = dates.map((d) => on(key, d));
            return vals.length && vals.every((v) => v != null)
                ? vals.reduce((a, b) => a + b, 0) / vals.length
                : null;
        },
    };
}
