// Assembles the self-contained widget HTML from shared source partials at
// server startup, so the shared design tokens, components, and MCP Apps host
// bridge live in exactly one place instead of being copy-pasted into five files.
//
// Nothing generated is committed: sources live under public/widgets/src/
// (templates/ + shared/), and each widget is stitched together on first use
// (and warmed at boot) into a single inlined HTML string, then cached. The
// iframe CSP forbids external CSS/JS, so "reuse" means inlining the partials —
// which is exactly what the `@include` markers below do.
//
// Template syntax: a partial is pulled in with a marker that is a valid CSS *and*
// JS comment, so a template still parses on its own:
//
//     /*@include shared/tokens.css@*/
//     /*@include shared/bridge.js@*/
//
// Markers resolve relative to public/widgets/src/ and expand recursively.

import { WIDGET_STRINGS_COMPACT } from "./copy/widgets.js";

const SRC_DIR = "./public/widgets/src";
const INCLUDE_RE = /\/\*@include\s+([^\s@]+)\s*@\*\//g;

// Second marker: inline a TypeScript module from src/ as plain JS.
//
//     /*@inlinets src/csv.ts@*/
//
// Exists so a widget can use tested server-side code instead of a hand-copied
// twin. The CSV parser is the case in point: it faces arbitrary user files, so it
// belongs in src/ with fixture tests, but the widget needs it inside the iframe
// where nothing can be imported. Transpiling the real module keeps the two from
// drifting. Only works for modules with NO runtime imports (csv.ts has none) —
// there is no bundler here, just type-stripping.
const INLINE_TS_RE = /\/\*@inlinets\s+([^\s@]+)\s*@\*\//g;

async function inlineTs(relPath: string): Promise<string> {
    const file = Bun.file(`./${relPath}`);
    if (!(await file.exists())) {
        throw new Error(`@inlinets source not found: ${relPath}`);
    }
    const ts = await file.text();
    if (/^\s*import\s/m.test(ts)) {
        throw new Error(
            `@inlinets ${relPath} has runtime imports; only self-contained modules can be inlined`,
        );
    }
    const js = new Bun.Transpiler({ loader: "ts" }).transformSync(ts);
    // Strip module syntax: the result is spliced into a plain <script>, where a
    // bare `export` is a syntax error.
    return js
        .replace(/^export\s+default\s+/gm, "")
        .replace(/^export\s+/gm, "")
        .replace(/^\s*export\s*\{[^}]*\};?\s*$/gm, "");
}

// Third marker: inline the widget UI-string dictionary as a plain-data JS
// const.
//
//     /*@i18n@*/
//
// Lives once, in shared/i18n.js (see that file for the runtime locale-pick/
// lookup helpers it defines around this data). Unlike @inlinets this has no
// source-file argument — WIDGET_STRINGS is a single, fixed, already-imported
// object (src/copy/widgets.ts) covering every locale, not a per-marker path.
// Plain JSON.stringify is enough because that dictionary is data-only (no
// functions) by design — see the doc comment on WidgetStrings.
const I18N_RE = /\/\*@i18n@\*\//g;

/**
 * Where get_nutrition_summary puts its MealContributors: the CallToolResult's
 * `_meta`, never `structuredContent`. Hosts cache tools/list for an unknown
 * (possibly multi-day) period and validate structuredContent against the
 * CACHED outputSchema, and Zod 4 emits additionalProperties:false on every
 * object — so a new structuredContent field fails the whole call ("must NOT
 * have additional properties") for every client with a stale list, which was
 * observed live on dev. `_meta` is not validated against outputSchema, is
 * "not intended for model context", and MCP Apps hosts hand the view the full
 * CallToolResult in ui/notifications/tool-result, so the widget still gets it
 * (shared/bridge.js passes it to render as the second argument). The
 * nutrition-summary template repeats this literal (it cannot import), so
 * src/mcp.test.ts checks the assembled widget contains it. The
 * domain prefix keeps it clear of the spec's reserved `_meta` names.
 */
export const MEAL_CONTRIBUTORS_META_KEY = "nutrition-mcp.com/meal-contributors";

/**
 * How many meals the summary widget lists per metric. MUST equal `CAP` in
 * public/widgets/src/shared/macros.js (mealList): get_nutrition_summary keeps
 * exactly the rows that list can show (topMealBreakdown in src/mcp.ts, plus
 * added sugar's `extra` rows from addedSugarExtra), so a larger CAP there would
 * list fewer meals than it claims room for, and a smaller one would ship rows
 * nobody sees. Lives here rather than in mcp.ts so the widget harness, which
 * cannot build the server, uses the same number; public/widgets/macros.test.ts
 * checks CAP against it.
 */
export const MEAL_BREAKDOWN_TOP_N = 8;

/**
 * Where get_weight_trends puts its trend and long-range series (the
 * WeightSeriesMeta built by analyzeWeightHistory in src/weight-trend.ts): the
 * CallToolResult's `_meta`, for the same frozen-outputSchema reason as
 * MEAL_CONTRIBUTORS_META_KEY above. The weight-trends template repeats this
 * literal, and src/mcp.test.ts checks the assembled widget contains it. A host
 * that drops `_meta` leaves the widget on its raw 7/14/30-day chart.
 */
export const WEIGHT_SERIES_META_KEY = "nutrition-mcp.com/weight-series";

/**
 * get_weight_trends' per-reading weigh-in list for the widget's Weigh-ins
 * view (WeightEntriesMeta, built by buildWeightEntriesMeta in
 * src/weight-widget.ts): local time, value and note of every weigh-in in the
 * last 365 days. `_meta`, not structuredContent (the output schema is
 * frozen). The weight-trends template repeats the literal (asserted in
 * src/mcp.test.ts); without it the view lists day averages without times.
 */
export const WEIGHT_ENTRIES_META_KEY = "nutrition-mcp.com/weight-entries";

/**
 * get_weight_trends' body-measurement history for the widget's Body
 * measurements cards (BodyMeasurementsMeta, buildBodyMeasurementsMeta in
 * src/weight-widget.ts). Dropped, never an error, when the read fails; the
 * widget then hides the section. Repeated as a literal in the template.
 */
export const BODY_MEASUREMENTS_META_KEY = "nutrition-mcp.com/body-measurements";

/**
 * Where get_trends puts its per-period averages when called with `group_by`
 * (the PeriodAveragesMeta built by buildPeriodAveragesMeta in src/periods.ts):
 * the CallToolResult's `_meta`, for the same frozen-outputSchema reason as the
 * two keys above. Absent without `group_by`. The trends template repeats this
 * literal, and src/mcp.test.ts checks the assembled widget contains it. A host
 * that drops `_meta` leaves the widget on its 7/14/30-day view.
 */
export const PERIOD_AVERAGES_META_KEY = "nutrition-mcp.com/period-averages";

/**
 * Where log_meal, update_meal, get_goal_progress, get_nutrition_summary and
 * get_trends put their added-sugar figures (the AddedSugarMeta built in
 * src/mcp.ts): the CallToolResult's `_meta`, for the same frozen-outputSchema
 * reason as the keys above — none of those tools' structuredContent can gain an
 * `added_sugar_g` field. Present on every return path of those tools. The
 * templates that read it repeat this literal, and src/mcp.test.ts checks the
 * assembled widgets contain it. A host that drops `_meta` leaves the strip
 * without an added-sugar cell, exactly as before the field existed.
 */
export const ADDED_SUGAR_META_KEY = "nutrition-mcp.com/added-sugar";

/**
 * `_meta` key for saturated fat, on the same tools as ADDED_SUGAR_META_KEY:
 * `{ v: 1, goal, days, meals }` built by buildSaturatedFatMeta
 * (src/saturated-fat.ts). Same reason for `_meta`: output schemas are frozen.
 * Widgets that draw the saturated-fat limit repeat this literal.
 */
export const SATURATED_FAT_META_KEY = "nutrition-mcp.com/saturated-fat";

/**
 * `_meta` key for sodium, on the same tools as SATURATED_FAT_META_KEY:
 * `{ v: 1, goal, days, meals, contributors?, extra? }` built by buildSodiumMeta
 * (src/sodium.ts), milligrams. Same reason for `_meta`: output schemas are
 * frozen. The meal-logged, nutrition-summary and goal-progress templates read
 * it (their sodium row / sodium goal row), the trends template its per-day
 * series; each repeats this literal, as any other widget that draws sodium
 * must.
 */
export const SODIUM_META_KEY = "nutrition-mcp.com/sodium";

/**
 * `_meta` key for active calories (energy burned in exercise), on
 * get_nutrition_summary, get_trends, get_goal_progress and the three
 * meal-progress tools (log_meal, update_meal, log_saved_meal):
 * `{ v: 1, days: [{ date, burned_kcal, credited_kcal }] }` built by
 * activityMetaFromDays (src/activity.ts), only for days in the tool's period
 * that carry activity, ascending by date. Omitted entirely when there is none.
 * Same reason for `_meta`: output schemas are frozen. The trends template
 * repeats this literal; nutrition-summary, meal-logged and goal-progress read
 * it through shared/activity.js, and judge calories left against the goal
 * plus the day's credit (#270).
 */
export const ACTIVITY_META_KEY = "nutrition-mcp.com/activity";
export const REBALANCE_META_KEY = "nutrition-mcp.com/calorie-rebalance";
export const CALORIE_TARGETS_META_KEY = "nutrition-mcp.com/calorie-targets";

/**
 * `_meta` key for the other goals' per-date targets, beside the calorie ones
 * above and on the same tools: `{ v: 1, days: { "YYYY-MM-DD": { carbs_g: 350,
 * … } } }` built by goalTargetsMeta (src/mcp/totals.ts). Only goals some
 * weekday overrides appear, each on every date; null is a date without that
 * goal. Absent without such overrides. The templates repeat this literal
 * through shared/goal-targets.js.
 */
export const GOAL_TARGETS_META_KEY = "nutrition-mcp.com/goal-targets";

/**
 * `_meta` key for the meal-planning partner on get_meal_plan (PartnerMeta in
 * src/mcp/partner.ts). `{ v: 1, view: "partner", name, added, goals }` on the
 * partner's plan: whose it is, the ids of the plans the user added there, and
 * the shared protein, carbs and fat goals. structuredContent's `logged` is
 * empty and `logged_calories` 0 in that view only because the frozen schema
 * requires them; logged meals are not shared, and the widget reads this key to
 * say so instead of claiming nothing was eaten. On the user's own plan
 * `{ v: 1, view: "own", name, added }`, always: `name: ""` and `added: []` when
 * no partner added anything. The meal-plan template repeats this literal.
 */
export const PARTNER_META_KEY = "nutrition-mcp.com/partner";

/**
 * `_meta` key for each breakdown row's local clock time, on log_meal,
 * update_meal, log_saved_meal and get_nutrition_summary:
 * `{ v: 1, times: ["HH:MM", …], current? }` built by buildMealTimesMeta
 * (src/meal-times.ts). `times` is aligned by position with
 * structuredContent.meals (the rows carry no id, and their schema is frozen);
 * `current`, on the three meal-progress tools only, is the position of the meal
 * the call wrote, or null. The meal-logged and nutrition-summary templates
 * repeat this literal, and src/mcp.test.ts checks the assembled widgets
 * contain it. A host that drops `_meta` leaves the rows without a time and the
 * meal-logged widget guessing the written meal from its description.
 */
export const MEAL_TIMES_META_KEY = "nutrition-mcp.com/meal-times";

/**
 * get_goal_progress's day detail (GoalDayMeta, built by buildGoalDayMeta in
 * src/goal-day.ts): the account's local clock when the date is today, each
 * breakdown row's local time and unrecorded nutrients (aligned by position
 * with structuredContent.meals), the day's water entries, and on today the
 * foods from the user's own recent log that the widget may name. In `_meta`
 * for the same frozen-outputSchema reason as the keys above, and only on that
 * tool. The goal-progress template repeats this literal; a host that drops
 * `_meta` leaves it without meal times, water entries or logged-food lines.
 */
export const GOAL_DAY_META_KEY = "nutrition-mcp.com/goal-day";

/**
 * Where get_trends says which local calendar day is "today" in the profile
 * timezone: `{ v: 1, today: "YYYY-MM-DD" }`. The trends widget compares it with
 * the series' last day to tell a still-running today (shown, labelled "so
 * far", left out of the averages) from a past window. `_meta`, not
 * structuredContent, because the output schema is frozen. The trends template
 * repeats this literal; without it (a host that drops `_meta`) the widget
 * falls back to the viewer's device date.
 */
export const LOCAL_TODAY_META_KEY = "nutrition-mcp.com/local-today";

/**
 * Where log_meal, update_meal, log_saved_meal, get_goal_progress and
 * get_nutrition_summary put the ingredients behind their breakdown rows (the
 * MealItemsMeta built by buildMealItemsMeta in src/meal-items.ts): the
 * CallToolResult's `_meta`, for the same frozen-outputSchema reason as the keys
 * above. `meals` is aligned by position with structuredContent.meals, since
 * the rows carry no id. Omitted when no row has items, so a result without
 * ingredients is unchanged, and also when reading the items failed (the tool
 * still succeeds). The templates that read it repeat this literal, and
 * src/mcp.test.ts checks the assembled widgets contain it. A host that drops
 * `_meta` leaves every row without an expander, exactly as before.
 */
export const MEAL_ITEMS_META_KEY = "nutrition-mcp.com/meal-items";

/**
 * Where each nutrient value came from (src/provenance.ts), for the CallToolResult's
 * `_meta`: the same frozen-outputSchema reason as the keys above. Shape
 * `{ v: 1, meals }`, with `meals` aligned by position with
 * structuredContent.meals, and each slot holding that meal's labels and its
 * items' labels (built by buildNutrientSourcesMeta). Carries the alcohol gate
 * of MEAL_ITEMS_META_KEY, and is omitted when nothing is labelled or the read
 * failed, so a host that drops `_meta` sees the tool exactly as before. No
 * widget reads it yet.
 */
export const NUTRIENT_SOURCES_META_KEY = "nutrition-mcp.com/nutrient-sources";

/**
 * Where get_digest puts everything its widget draws beyond the minimal
 * structuredContent: the DigestMeta built by computeDigest (src/digest.ts),
 * `{ v: 1, period, mode, metrics, verdict, trends, water, weight, meals,
 * habits, highlights, rest, ... }` — codes and numbers only, so the widget
 * assembles every string in the user's language. In `_meta` for the same
 * frozen-outputSchema reason as the keys above: the payload can grow (as v
 * stays 1 for additive changes) without touching the advertised schema. The
 * digest template repeats this literal, and src/mcp.test.ts checks the
 * assembled widget contains it. A host that drops `_meta` leaves the widget
 * on its averages-only view of structuredContent.
 */
export const DIGEST_META_KEY = "nutrition-mcp.com/digest";

/**
 * The user's widget display preferences that a widget needs at render time,
 * `{ v: 1, expanded?: true, pinned?: ["protein_g", …], locale_unset?: true }`: `expanded` is profiles.widgets_expanded (set via
 * set_widget_display's `expanded`), and makes every widget with a Show more
 * button open with it already pressed. `pinned` is profiles.pinned_metrics as
 * payload field names (src/pinned-metrics.ts), at most 3 in display order: the
 * nutrient cards meal-logged keeps under its calorie gauge (`pinnedKeys` in
 * shared/bridge.js); the other widgets ignore it. Each of the two is sent
 * only when set. `locale_unset` marks a user who never ran set_language: the
 * frozen schemas make structuredContent.locale a plain string, so it says "en"
 * for them too, and without this flag a widget cannot tell that default from a
 * chosen English (`withHostLocale` in shared/bridge.js then uses the host's
 * language). In `_meta` because output
 * schemas are frozen; read once, in shared/bridge.js (`widgetPrefs`), which
 * every template includes, so the literal is repeated there only. A host that
 * drops `_meta`, or still runs a cached pre-change widget, opens collapsed.
 */
export const WIDGET_PREFS_META_KEY = "nutrition-mcp.com/widget-prefs";

// ui:// resource name → template file under src/templates/.
export const WIDGET_TEMPLATES: Record<string, string> = {
    "nutrition-summary": "nutrition-summary.html",
    "goal-progress": "goal-progress.html",
    "meal-logged": "meal-logged.html",
    trends: "trends.html",
    "weight-trends": "weight-trends.html",
    "import-meals": "import-meals.html",
    digest: "digest.html",
    "meal-plan": "meal-plan.html",
    // Dev-only visual reference for the shared components. Listed here so it is
    // assembled and covered by widgets.test.ts, but NO ui:// resource and no
    // tool reference it, so no client can reach it. View via `bun run harness`.
    "component-gallery": "component-gallery.html",
};

const cache = new Map<string, string>();

async function readSrc(relPath: string): Promise<string> {
    const file = Bun.file(`${SRC_DIR}/${relPath}`);
    if (!(await file.exists())) {
        throw new Error(`widget source partial not found: ${relPath}`);
    }
    return file.text();
}

// Expand every @include marker in `text`, recursively, guarding against cycles.
async function resolveIncludes(
    text: string,
    fromPath: string,
    stack: string[],
): Promise<string> {
    const matches = [...text.matchAll(INCLUDE_RE)];
    if (matches.length === 0) return text;

    // Resolve each unique partial once, then substitute.
    const resolved = new Map<string, string>();
    for (const m of matches) {
        const rel = m[1];
        if (!rel || resolved.has(rel)) continue;
        if (stack.includes(rel)) {
            throw new Error(`@include cycle: ${[...stack, rel].join(" -> ")}`);
        }
        const raw = await readSrc(rel);
        resolved.set(rel, await resolveIncludes(raw, rel, [...stack, rel]));
    }
    return text.replace(INCLUDE_RE, (_full, rel) => resolved.get(rel) ?? "");
}

async function assemble(templateFile: string): Promise<string> {
    const template = await readSrc(`templates/${templateFile}`);
    const withPartials = await resolveIncludes(template, templateFile, [
        `templates/${templateFile}`,
    ]);

    // @inlinets and @i18n run after @include so a shared partial can pull
    // either in too.
    const tsMatches = [...withPartials.matchAll(INLINE_TS_RE)];
    const compiled = new Map<string, string>();
    for (const m of tsMatches) {
        const rel = m[1];
        if (!rel || compiled.has(rel)) continue;
        compiled.set(rel, await inlineTs(rel));
    }
    const withTs =
        tsMatches.length === 0
            ? withPartials
            : withPartials.replace(
                  INLINE_TS_RE,
                  (_full, rel) => compiled.get(rel) ?? "",
              );

    if (!I18N_RE.test(withTs)) return withTs;
    I18N_RE.lastIndex = 0;
    const stringsLiteral = `const WIDGET_STRINGS = ${JSON.stringify(WIDGET_STRINGS_COMPACT)};`;
    return withTs.replace(I18N_RE, stringsLiteral);
}

// Return the fully-inlined HTML for a widget, assembling+caching on first use.
export async function getWidgetHtml(key: string): Promise<string> {
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    const templateFile = WIDGET_TEMPLATES[key];
    if (!templateFile) throw new Error(`unknown widget: ${key}`);
    const html = await assemble(templateFile);
    cache.set(key, html);
    return html;
}

// Assemble every widget once so a broken partial/marker fails fast at startup
// rather than on a client's first tool call.
export async function warmWidgets(): Promise<void> {
    await Promise.all(
        Object.keys(WIDGET_TEMPLATES).map((key) => getWidgetHtml(key)),
    );
}
