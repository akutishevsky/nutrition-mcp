// Active calories (ACTIVITY_META_KEY, src/widgets.ts) for the cards that judge
// a day's calories: meal-logged, nutrition-summary and goal-progress. Pure
// functions, no DOM access, so a test can evaluate a template's script.
//
// The server's rule (src/activity.ts): the credited share of what was burned
// counts against intake, and the calorie goal itself never changes. A card
// that states calories "left" therefore compares the food eaten with the goal
// plus the day's credit, and says so ("of 2,000 + 400 active"), rather than
// with the goal alone (#270: the meal card said 100 left where the tool's own
// text said 500 under).

// Must equal ACTIVITY_META_KEY in src/widgets.ts.
const ACTIVITY_META_KEY = "nutrition-mcp.com/activity";

// The `_meta` payload, untrusted: { v: 1, days: [{ date, burned_kcal,
// credited_kcal }] }. Each day is rebuilt from its own fields and kept only
// with a real date and finite, non-negative figures. Null when nothing usable
// is left.
function activityPayload(raw) {
    if (!raw || typeof raw !== "object" || raw.v !== 1) return null;
    if (!Array.isArray(raw.days)) return null;
    const out = [];
    for (const d of raw.days) {
        if (!d || typeof d !== "object") continue;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d.date ?? ""))) continue;
        const b = d.burned_kcal;
        const c = d.credited_kcal;
        if (!Number.isFinite(b) || b < 0) continue;
        if (!Number.isFinite(c) || c < 0) continue;
        out.push({ date: d.date, burned: b, credited: c });
    }
    return out.length ? out : null;
}

// The kcal credited on one date, 0 when the payload has none for it.
function activityCreditOn(act, date) {
    if (!act) return 0;
    const day = act.find((d) => d.date === date);
    return day ? day.credited : 0;
}
