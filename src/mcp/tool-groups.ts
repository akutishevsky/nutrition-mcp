import type { RegistrationFilter } from "./context.js";
import { buildServerInstructions } from "./constants.js";

// Tool groups a client can pick in the connector URL, e.g.
// /mcp?tools=meals,water. The full tools/list is ~170 kB, which a
// self-hosted model with a small context window cannot carry; a subset is
// the same tools with the same schemas, just fewer of them. Plain /mcp always
// serves everything, and nothing here changes it.
//
// The parameter is part of the URL a user saved in their client, so a group
// name is a public contract: adding a group or a tool is fine, renaming or
// removing one breaks saved connections.
//
// Every registered tool belongs to exactly one group or to CORE_TOOLS
// ("every registered tool is in exactly one group" in suites/tool-groups.ts).
export const TOOL_GROUP_NAMES = [
    "meals",
    "import",
    "saved",
    "plans",
    "foods",
    "water",
    "weight",
    "body",
    "activity",
    "sleep",
    "goals",
    "insights",
    "settings",
    "account",
] as const;

export type ToolGroup = (typeof TOOL_GROUP_NAMES)[number];

// On every connection: the clock and the timezone every dated entry depends on.
export const CORE_TOOLS = [
    "get_current_time",
    "get_profile",
    "set_timezone",
] as const;

// `resources` are registration names. A tool whose result renders in a widget
// needs that widget's resource in its own group, so two groups may list the
// same one.
export const TOOL_GROUPS: Record<
    ToolGroup,
    { tools: readonly string[]; resources: readonly string[] }
> = {
    meals: {
        tools: [
            "log_meal",
            "update_meal",
            "delete_meal",
            "get_meals_today",
            "get_meals_by_date",
            "get_meals_by_date_range",
            "search_meals",
        ],
        resources: ["meal-logged-widget"],
    },
    import: {
        tools: ["start_meal_import", "bulk_import_meals"],
        resources: ["import-meals-widget"],
    },
    saved: {
        tools: [
            "save_meal",
            "get_saved_meals",
            "log_saved_meal",
            "update_saved_meal",
            "delete_saved_meal",
        ],
        resources: ["meal-logged-widget"],
    },
    plans: {
        tools: [
            "plan_meal",
            "get_meal_plan",
            "confirm_planned_meal",
            "update_planned_meal",
            "delete_planned_meal",
        ],
        resources: ["meal-plan-widget", "meal-logged-widget"],
    },
    foods: {
        tools: ["lookup_barcode", "search_foods", "get_food_macros"],
        resources: [],
    },
    water: {
        tools: [
            "log_water",
            "get_water_today",
            "get_water_by_date",
            "delete_water",
        ],
        resources: [],
    },
    weight: {
        tools: [
            "log_weight",
            "get_weight_today",
            "get_weight_by_date",
            "get_weight_by_date_range",
            "get_weight_trends",
            "update_weight",
            "delete_weight",
            "set_weight_unit",
        ],
        resources: ["weight-trends-widget"],
    },
    body: {
        tools: [
            "log_body_measurement",
            "get_body_measurements",
            "update_body_measurement",
            "delete_body_measurement",
            "set_length_unit",
        ],
        resources: [],
    },
    activity: {
        tools: [
            "log_active_calories",
            "get_active_calories",
            "delete_active_calories",
            "set_activity_credit",
        ],
        resources: [],
    },
    sleep: {
        tools: ["log_sleep", "get_sleep", "delete_sleep"],
        resources: [],
    },
    goals: {
        tools: [
            "set_nutrition_goals",
            "get_nutrition_goals",
            "get_goal_progress",
        ],
        resources: ["goal-progress-widget"],
    },
    insights: {
        tools: [
            "get_nutrition_summary",
            "get_digest",
            "get_trends",
            "get_meal_patterns",
        ],
        resources: [
            "nutrition-summary-widget",
            "digest-widget",
            "trends-widget",
            "weekly-summary",
        ],
    },
    // Apart from account, so that changing a preference does not put
    // delete_account in front of a small model.
    settings: {
        tools: ["set_language", "set_alcohol_tracking", "set_widget_display"],
        resources: [],
    },
    account: {
        tools: ["export_all_data", "delete_account"],
        resources: [],
    },
};

/** The URL parameter, on /mcp only. */
export const TOOL_GROUPS_PARAM = "tools";

export type ToolGroupSelection =
    { ok: true; groups: ToolGroup[] | null } | { ok: false; message: string };

const MAX_ECHOED_NAMES = 5;
const MAX_ECHOED_NAME_CHARS = 40;

/**
 * Read the group selection off a request URL. No parameter means every tool
 * (null). Names are comma-separated, case-insensitive and may repeat, also
 * across several `tools` parameters; the result is in TOOL_GROUP_NAMES order.
 * An unknown name is refused rather than skipped: a typo that silently dropped
 * a group would look like a missing feature.
 */
export function parseToolGroups(url: string): ToolGroupSelection {
    const values = new URL(url).searchParams.getAll(TOOL_GROUPS_PARAM);
    if (values.length === 0) return { ok: true, groups: null };

    const names = new Set(
        values
            .flatMap((v) => v.split(/[\s,]+/))
            .filter((v) => v.length > 0)
            .map((v) => v.toLowerCase()),
    );
    const known: readonly string[] = TOOL_GROUP_NAMES;
    const unknown = [...names].filter((n) => !known.includes(n));
    const available = `Available groups: ${TOOL_GROUP_NAMES.join(", ")}. Without the ${TOOL_GROUPS_PARAM} parameter every tool is available.`;
    if (unknown.length > 0) {
        const echoed = unknown
            .slice(0, MAX_ECHOED_NAMES)
            .map((n) => JSON.stringify(n.slice(0, MAX_ECHOED_NAME_CHARS)))
            .join(", ");
        return {
            ok: false,
            message: `Unknown tool group in the URL's ${TOOL_GROUPS_PARAM} parameter: ${echoed}. ${available}`,
        };
    }
    if (names.size === 0) {
        return {
            ok: false,
            message: `The URL's ${TOOL_GROUPS_PARAM} parameter names no tool group. ${available}`,
        };
    }
    return {
        ok: true,
        groups: TOOL_GROUP_NAMES.filter((g) => names.has(g)),
    };
}

/** What a server for these groups registers, and the instructions it sends. */
export function registrationForGroups(
    groups: readonly ToolGroup[],
): RegistrationFilter {
    return {
        tools: new Set([
            ...CORE_TOOLS,
            ...groups.flatMap((g) => TOOL_GROUPS[g].tools),
        ]),
        resources: new Set(groups.flatMap((g) => TOOL_GROUPS[g].resources)),
        instructions: buildServerInstructions(groups),
    };
}
