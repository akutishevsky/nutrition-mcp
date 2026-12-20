import { ToolError } from "../errors.js";
import type { MealItemValues, NutrientValues } from "../meal-items.js";
import { isMealType, type MealType } from "../meal-types.js";
import { decodeEscapeSequences } from "../normalize.js";
import type { NutrientSources, SourceDetail } from "../provenance.js";
import { zonedDayStartUtc, zonedNextDayStartUtc } from "../tz.js";
import { toStoredInteger } from "../units.js";
import {
    assertWindowComplete,
    deriveIdempotencyKey,
    fetchAllPages,
    getSupabase,
    isUuid,
    selectAllForUser,
} from "./client.js";
import {
    NUTRIENT_KEYS,
    itemPayload,
    nutrientsFromRow,
    provenanceFromRow,
    selectItemsByParent,
    withProvenance,
} from "./meal-helpers.js";
import {
    mealRpcPayload,
    type MealInput,
    type MealInsertResult,
} from "./meals.js";

/** A meal put on the calendar ahead of time. It is not a meal: nothing that
 *  reads meals sees it until confirmPlannedMeal moves it there. */
export interface PlannedMeal extends NutrientValues {
    id: string;
    user_id: string;
    planned_for: string;
    meal_type: MealType;
    description: string;
    notes: string | null;
    saved_meal_id: string | null;
    /** The current partner, when they added it to this user's plan; null when
     *  the user did, or when that pairing has ended. */
    planned_by: string | null;
    /** A partner added it, possibly a former one: unlike planned_by it
     *  survives a disconnect, so the text is still treated as another
     *  person's. Says that, never who. */
    added_by_partner: boolean;
    /** The user planned it from a saved meal with SavedMeal.added_by_partner:
     *  the text is another person's, but no partner put it on this plan. */
    partner_text: boolean;
    created_at: string;
    updated_at: string;
    nutrient_sources?: NutrientSources | null;
    source_detail?: SourceDetail | null;
}

export interface PlannedMealWithItems extends PlannedMeal {
    items: MealItemValues[];
}

export interface PlannedMealInput extends Partial<NutrientValues> {
    planned_for: string;
    meal_type: MealType;
    description: string;
    notes?: string;
    saved_meal_id?: string;
    nutrient_sources?: NutrientSources | null;
    source_detail?: SourceDetail | null;
}

export interface PlannedMealUpdate {
    planned_for?: string;
    meal_type?: MealType;
    description?: string;
    notes?: string;
}

export function plannedMealFromRow(row: Record<string, unknown>): PlannedMeal {
    // The column's check constraint lists exactly MEAL_TYPES.
    if (!isMealType(row.meal_type))
        throw new Error("planned meal row has a meal_type outside MEAL_TYPES");
    return {
        id: String(row.id),
        user_id: String(row.user_id),
        planned_for: String(row.planned_for),
        meal_type: row.meal_type,
        description: String(row.description),
        notes: row.notes == null ? null : String(row.notes),
        saved_meal_id:
            row.saved_meal_id == null ? null : String(row.saved_meal_id),
        planned_by: row.planned_by == null ? null : String(row.planned_by),
        added_by_partner: row.added_by_partner === true,
        partner_text: row.partner_text === true,
        created_at: String(row.created_at),
        updated_at: String(row.updated_at),
        ...nutrientsFromRow(row),
        ...provenanceFromRow(row),
    };
}

async function withItems(
    userId: string,
    planned: PlannedMeal[],
): Promise<PlannedMealWithItems[]> {
    const items = await selectItemsByParent(
        "planned_meal_items",
        "planned_meal_id",
        userId,
        planned.map((p) => p.id),
    );
    return planned.map((p) => ({ ...p, items: items.get(p.id) ?? [] }));
}

/** insert_planned_meal refused the plan: the user already holds the most
 *  planned meals allowed (MAX_PLANNED_MEALS_PER_USER). The rpc counts under a
 *  per-user lock, so this holds even when concurrent calls both passed the
 *  tool's own count. */
export class PlannedMealLimitError extends Error {
    override name = "PlannedMealLimitError";
    constructor() {
        super("planned meal limit reached");
    }
}

/** The error insert_planned_meal raises over the cap
 *  (20261207120000_planned_meals_limit.sql). */
export function isPlannedMealLimitError(error: {
    code?: string;
    message?: string;
}): boolean {
    return error.code === "P0001" && error.message === "planned_meal_limit";
}

/** The jsonb object insert_planned_meal reads for one plan. */
export function plannedMealRpcPayload(
    input: PlannedMealInput,
): Record<string, unknown> {
    const meal: Record<string, unknown> = {
        planned_for: input.planned_for,
        meal_type: input.meal_type,
        description: decodeEscapeSequences(input.description),
        notes: input.notes != null ? decodeEscapeSequences(input.notes) : null,
        saved_meal_id: input.saved_meal_id ?? null,
        nutrient_sources: input.nutrient_sources ?? null,
        source_detail: input.source_detail ?? null,
    };
    for (const key of NUTRIENT_KEYS) {
        const value = input[key];
        meal[key] =
            value == null
                ? null
                : key === "calories"
                  ? toStoredInteger(value)
                  : value;
    }
    return meal;
}

export async function createPlannedMeal(
    userId: string,
    input: PlannedMealInput,
    items: MealItemValues[],
): Promise<PlannedMealWithItems> {
    const { data, error } = await getSupabase().rpc("insert_planned_meal", {
        p_user_id: userId,
        p_meal: plannedMealRpcPayload(input),
        p_items: items.map(itemPayload),
    });
    if (error) {
        if (isPlannedMealLimitError(error)) throw new PlannedMealLimitError();
        throw new Error(`Failed to plan meal: ${error.message}`);
    }
    return {
        ...plannedMealFromRow(data as Record<string, unknown>),
        items,
    };
}

export async function getPlannedMealsInRange(
    userId: string,
    startDate: string,
    endDate: string,
    tz: string,
): Promise<PlannedMealWithItems[]> {
    const startUtc = zonedDayStartUtc(startDate, tz).toISOString();
    const endUtc = zonedNextDayStartUtc(endDate, tz).toISOString();
    let expected: number | null = null;
    const rows = await fetchAllPages<Record<string, unknown>>(
        async (from, to) => {
            const { data, error, count } = await getSupabase()
                .from("planned_meals")
                .select("*", from === 0 ? { count: "exact" } : undefined)
                .eq("user_id", userId)
                .gte("planned_for", startUtc)
                .lt("planned_for", endUtc)
                .order("planned_for", { ascending: true })
                .order("id", { ascending: true })
                .range(from, to);
            if (error)
                throw new Error(
                    `Failed to get planned meals: ${error.message}`,
                );
            if (from === 0) expected = count ?? null;
            return (data as Record<string, unknown>[]) ?? [];
        },
    );
    assertWindowComplete("planned meals", rows.length, expected);
    return withItems(userId, rows.map(plannedMealFromRow));
}

export async function getPlannedMeal(
    userId: string,
    id: string,
): Promise<PlannedMealWithItems | null> {
    if (!isUuid(id)) return null;
    const { data, error } = await getSupabase()
        .from("planned_meals")
        .select("*")
        .eq("id", id)
        .eq("user_id", userId)
        .maybeSingle();
    if (error) throw new Error(`Failed to get planned meal: ${error.message}`);
    if (!data) return null;
    const [planned] = await withItems(userId, [
        plannedMealFromRow(data as Record<string, unknown>),
    ]);
    return planned ?? null;
}

export async function countPlannedMeals(userId: string): Promise<number> {
    const { count, error } = await getSupabase()
        .from("planned_meals")
        .select("id", { count: "exact", head: true })
        .eq("user_id", userId);
    if (error)
        throw new Error(`Failed to count planned meals: ${error.message}`);
    return count ?? 0;
}

/** How many of the user's plans fall before `beforeUtc`, and the earliest
 *  and latest one's planned_for. Past plans are kept and count toward the
 *  cap, but get_meal_plan starts at today, so the cap's refusal names where
 *  they are. The cap bounds the rows read (MAX_PLANNED_MEALS_PER_USER). */
export async function summarizePlannedMealsBefore(
    userId: string,
    beforeUtc: string,
): Promise<{ count: number; earliest: string | null; latest: string | null }> {
    const { data, error } = await getSupabase()
        .from("planned_meals")
        .select("planned_for")
        .eq("user_id", userId)
        .lt("planned_for", beforeUtc)
        .order("planned_for", { ascending: true });
    if (error)
        throw new Error(`Failed to count past planned meals: ${error.message}`);
    const rows = (data as { planned_for: string }[] | null) ?? [];
    return {
        count: rows.length,
        earliest: rows.length > 0 ? String(rows[0]!.planned_for) : null,
        latest: rows.length > 0 ? String(rows.at(-1)!.planned_for) : null,
    };
}

export async function updatePlannedMeal(
    userId: string,
    id: string,
    fields: PlannedMealUpdate,
): Promise<PlannedMealWithItems | null> {
    if (!isUuid(id)) return null;
    const update: Record<string, unknown> = {
        updated_at: new Date().toISOString(),
    };
    if (fields.planned_for !== undefined)
        update.planned_for = fields.planned_for;
    if (fields.meal_type !== undefined) update.meal_type = fields.meal_type;
    if (fields.description !== undefined)
        update.description = decodeEscapeSequences(fields.description);
    if (fields.notes !== undefined)
        update.notes = decodeEscapeSequences(fields.notes);
    const { data, error } = await getSupabase()
        .from("planned_meals")
        .update(update)
        .eq("id", id)
        .eq("user_id", userId)
        .select("*");
    if (error)
        throw new Error(`Failed to update planned meal: ${error.message}`);
    const row = (data as Record<string, unknown>[] | null)?.[0];
    if (!row) return null;
    const [planned] = await withItems(userId, [plannedMealFromRow(row)]);
    return planned ?? null;
}

export async function deletePlannedMeal(
    userId: string,
    id: string,
): Promise<PlannedMeal | null> {
    if (!isUuid(id)) return null;
    const { data, error } = await getSupabase()
        .from("planned_meals")
        .delete()
        .eq("id", id)
        .eq("user_id", userId)
        .select();
    if (error)
        throw new Error(`Failed to delete planned meal: ${error.message}`);
    const row = (data as Record<string, unknown>[] | null)?.[0];
    return row ? plannedMealFromRow(row) : null;
}

/** The server-derived idempotency key for the meal a plan becomes. It is
 *  scoped to the plan's id, not the meal's content: plans given as a bare
 *  date all sit at local noon, so two identical plans for one day would share
 *  a content digest (mealIdempotencyKey) and the second confirm would merge
 *  into the first meal and drop its plan. A repeat confirm of the same plan is
 *  already stopped by the rpc's delete-as-lock, so nothing else needs the
 *  digest to match.
 *
 *  The "plan:" prefix (not "auto:") keeps updatedMealIdempotencyKey from
 *  recomputing it from content on edit: two confirmed meals with identical
 *  content and time, or one matching a log_meal meal, would otherwise both
 *  land on the same content digest and the second edit would violate
 *  uniq_meals_user_idem. */
export function plannedMealIdempotencyKey(
    userId: string,
    plannedId: string,
): string {
    const derived = deriveIdempotencyKey(["planned_meal", userId, plannedId]);
    return `plan:${derived.slice(derived.indexOf(":") + 1)}`;
}

/** Logs the plan through the confirm_planned_meal rpc with a plan-scoped
 *  idempotency key (plannedMealIdempotencyKey), so each confirmed plan is its
 *  own meal. Null when the plan is gone, including when a concurrent call
 *  confirmed it first. The rpc sets the meal's added_by_partner from the
 *  plan's added_by_partner or partner_text. */
export async function confirmPlannedMeal(
    userId: string,
    plannedId: string,
    input: MealInput,
): Promise<MealInsertResult | null> {
    if (!isUuid(plannedId)) return null;
    const meal: MealInput =
        input.calories == null
            ? input
            : { ...input, calories: toStoredInteger(input.calories) };
    const loggedAt = meal.logged_at ?? new Date().toISOString();
    const { data, error } = await getSupabase().rpc("confirm_planned_meal", {
        p_user_id: userId,
        p_planned_id: plannedId,
        p_meal: mealRpcPayload(
            meal,
            loggedAt,
            plannedMealIdempotencyKey(userId, plannedId),
        ),
        p_items: (meal.items ?? []).map(itemPayload),
    });
    if (error) {
        // The saved meal the plan came from was deleted after the plan was
        // read. The transaction rolled back, and the plan's own link is now
        // null (on delete set null), so the same call succeeds again.
        if (error.code === "23503" && meal.saved_meal_id)
            throw new ToolError(
                "The saved meal this plan was made from was just deleted, so nothing was logged; confirming the plan again logs it without that link.",
            );
        throw new Error(`Failed to confirm planned meal: ${error.message}`);
    }
    return (data as MealInsertResult | null) ?? null;
}

// ---------- Export readers (see src/export.ts) ----------

export function getAllPlannedMeals(userId: string): Promise<PlannedMeal[]> {
    return selectAllForUser<Record<string, unknown>>(
        "planned_meals",
        "*",
        "planned meals",
        userId,
        ["planned_for", "id"],
        "id",
    ).then((rows) => rows.map(plannedMealFromRow));
}

export interface PlannedMealItemRow extends MealItemValues {
    id: string;
    planned_meal_id: string;
    user_id: string;
}

export function getAllPlannedMealItems(
    userId: string,
): Promise<PlannedMealItemRow[]> {
    return selectAllForUser<PlannedMealItemRow>(
        "planned_meal_items",
        "*",
        "planned meal items",
        userId,
        ["planned_meal_id", "position", "id"],
        "id",
    ).then((rows) => rows.map(withProvenance));
}
