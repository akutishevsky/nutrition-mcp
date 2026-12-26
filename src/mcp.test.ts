import { afterAll, beforeEach, mock } from "bun:test";
import { ToolError } from "./errors.js";
import { MAX_PLANNED_MEALS_PER_USER } from "./mcp/constants.js";
import { registerFoodSuites } from "./mcp/suites/foods.js";
import { registerGoalSuites } from "./mcp/suites/goals.js";
import { registerInsightSuites } from "./mcp/suites/insights.js";
import { registerMealSuites } from "./mcp/suites/meals.js";
import { registerMetricSuites } from "./mcp/suites/metrics.js";
import { registerNutrientSuites } from "./mcp/suites/nutrients.js";
import { registerPartnerSuites } from "./mcp/suites/partners.js";
import { registerPlannedMealSuites } from "./mcp/suites/planned-meals.js";
import { registerProtocolSuites } from "./mcp/suites/protocol.js";
import { registerSavedMealSuites } from "./mcp/suites/saved-meals.js";
import { registerToolGroupSuites } from "./mcp/suites/tool-groups.js";
import {
    ACTIVE_ID,
    PROFILE_BASE,
    WATER_ID,
    WEIGHT_ID,
    db,
    goals,
    measurementRow,
    partnerPlanRow,
    plannedMealRow,
    savedMealId,
    savedMealRow,
    sleepRow,
    storedMeal,
} from "./mcp/test-harness.js";
import { MEAL_NUTRIENT_KEYS, type MealItemValues } from "./meal-items.js";
import { isSameSleep } from "./sleep.js";
import type {
    BodyMeasurementEntry,
    NutritionGoals,
    PlannedMealWithItems,
    SavedMealWithItems,
    WaterEntry,
    WeightEntry,
} from "./supabase.js";
import * as actualSupabase from "./supabase.js";

// Snapshot BEFORE mock.module runs: Bun patches a mocked module's namespace
// in place, so restoring from the live `actualSupabase` afterwards would hand
// the next file the mock again. Restore from this copy.
const realSupabase = { ...actualSupabase };

// Plan-scoped idempotency keys confirmPlannedMeal's mock has logged.
const confirmedPlanKeys = new Set<string>();

/** A stored row no longer holds a write's guard (the fake's SnapshotConflictError
 *  test): compares every guarded column the way the real jsonb / IS NULL filter does. */
function storedMoved(row: object, guard: object): boolean {
    return Object.entries(guard).some(
        ([column, value]) =>
            JSON.stringify(value ?? null) !==
            JSON.stringify((row as Record<string, unknown>)[column] ?? null),
    );
}

function fakeUpdateSavedMeal(
    id: string,
    fields: Record<string, unknown>,
    items: MealItemValues[] | null,
) {
    const current = db.savedMeals.find((s) => s.id === id);
    if (!current) return null;
    const name = fields.name as string | undefined;
    const clash =
        name !== undefined
            ? db.savedMeals.find(
                  (s) =>
                      s.id !== id &&
                      s.name.toLowerCase() === name.toLowerCase(),
              )
            : undefined;
    if (clash) throw new realSupabase.SavedMealNameTaken(clash.id);
    db.savedMealUpdates.push({ id, fields, items });
    const defined = Object.fromEntries(
        Object.entries(fields).filter(([, v]) => v !== undefined),
    );
    const next = {
        ...current,
        ...defined,
        items: items ?? current.items,
    } as SavedMealWithItems;
    db.savedMeals = db.savedMeals.map((s) => (s.id === id ? next : s));
    return next;
}

/** The row insert_planned_meal would store for a plan. */
function fakePlannedMeal(
    userId: string,
    input: Record<string, unknown>,
    items: MealItemValues[],
): PlannedMealWithItems {
    return plannedMealRow({
        id: savedMealId(0xc00 + db.plannedMeals.length + 1),
        user_id: userId,
        planned_for: input.planned_for as string,
        meal_type: input.meal_type as PlannedMealWithItems["meal_type"],
        description: input.description as string,
        notes: (input.notes as string | undefined) ?? null,
        saved_meal_id: (input.saved_meal_id as string | undefined) ?? null,
        ...Object.fromEntries(
            MEAL_NUTRIENT_KEYS.map((k) => [
                k,
                (input[k] as number | null | undefined) ?? null,
            ]),
        ),
        nutrient_sources:
            (input.nutrient_sources as PlannedMealWithItems["nutrient_sources"]) ??
            null,
        source_detail:
            (input.source_detail as PlannedMealWithItems["source_detail"]) ??
            null,
        partner_text: partnerTextMark(input.saved_meal_id) !== null,
        items,
    });
}

/** The mark the insert rpcs read off the saved meal an entry comes from: the
 *  partner's text stays the partner's on every copy. */
function partnerTextMark(savedMealId: unknown) {
    return db.savedMeals.some((s) => s.id === savedMealId && s.added_by_partner)
        ? { added_by_partner: true }
        : null;
}

/** The two PostgREST reads behind HealthSyncStore.getLinkStatus, plus
 *  update_meal's stored-sugar read (`meals` by id), and nothing else: any
 *  other select through this stub has no chain to call. */
function healthSyncSelect(table: string) {
    let idFilter: string | null = null;
    const chain = {
        eq: (column: string, value: string) => {
            if (column === "id") idFilter = value;
            return chain;
        },
        gt: () => chain,
        not: () => chain,
        order: () => chain,
        limit: async () => ({
            data:
                table === "health_sync_days" && db.healthSyncSentThrough
                    ? [{ date: db.healthSyncSentThrough }]
                    : [],
            error: null,
        }),
        maybeSingle: async () => {
            db.storedMealReads += table === "meals" ? 1 : 0;
            return {
                data:
                    table === "health_sync_links"
                        ? db.healthSyncLink
                        : table === "meals"
                          ? (db.meals.find((m) => m.id === idFilter) ?? null)
                          : null,
                error: null,
            };
        },
    };
    return chain;
}

mock.module("./supabase.js", () => ({
    ...actualSupabase,
    // analytics.ts persists every tool call through getSupabase(); intercept it
    // so a test never depends on Supabase env vars being present, and so the
    // rows it would have written can be asserted on.
    getSupabase: () => ({
        from: (table: string) => ({
            insert: async (row: Record<string, unknown>) => {
                if (table === "tool_analytics") db.analyticsRows.push(row);
                return { error: null };
            },
            select: () => healthSyncSelect(table),
        }),
    }),
    deleteAllUserData: async () => {
        db.accountWipes += 1;
    },
    getProfile: async (userId: string) => {
        db.profileReads.push(userId);
        return db.profile;
    },
    getUserTimezone: async () => db.profile?.timezone ?? "UTC",
    getNutritionGoals: async () => db.goals,
    getRebalanceInputs: async (
        _user: string,
        _revision: string,
        _date: string,
        _tz: string,
        start: string,
    ) => {
        if (db.rebalanceReadError) throw db.rebalanceReadError;
        return structuredClone(rebalanceInputs(start));
    },
    saveCalorieRebalance: async (
        user: string,
        revision: string,
        _today: string,
        _tz: string,
        state: NonNullable<NutritionGoals["rebalance"]>,
        inputs: actualSupabase.RebalanceInputs | null,
    ) => {
        db.beforeRebalanceSave?.();
        if (inputs && !Bun.deepEquals(inputs, rebalanceInputs(inputs.start)))
            throw new ToolError("Stale inputs");
        if (
            !db.goals ||
            db.goals.user_id !== user ||
            db.goals.rebalance_version !== revision
        )
            throw new ToolError("Stale plan");
        db.goals = {
            ...db.goals,
            rebalance: state,
            rebalance_version: crypto.randomUUID(),
        };
        return db.goals.rebalance_version;
    },
    getMealsByDate: async () =>
        db.sameDayMeals.length
            ? [...db.meals, ...db.sameDayMeals].sort((a, b) =>
                  a.logged_at < b.logged_at ? -1 : 1,
              )
            : db.meals,
    getWaterByDate: async () => db.waterByDate,
    // The range readers behind get_nutrition_summary. They ignore the dates and
    // hand back whatever the test staged: the fixtures below already sit inside
    // the window they ask for, and filtering here would only re-implement the
    // query under test. Paging, ordering and the count reconcile belong to the
    // real reader, driven against a stubbed fetch in supabase-window.test.ts.
    getMealsInRange: async (_userId: string, s: string, e: string) => {
        db.mealRangeArgs.push([s, e]);
        if (db.failWith) throw db.failWith;
        return s !== e && db.priorMeals.length
            ? [...db.priorMeals, ...db.meals]
            : db.meals;
    },
    // get_trends' group_by: the goal in effect on each past day.
    getNutritionGoalsHistory: async () => {
        db.goalsHistoryReads += 1;
        return db.goalsHistory;
    },
    hasMealsBefore: async (_userId: string, date: string) => {
        db.mealsBeforeArgs.push(date);
        return db.mealsBefore;
    },
    getWaterInRange: async () => db.water,
    // get_weight_by_date_range's reader; its range guard is what is under test.
    getWeightInRange: async () => {
        db.weightReads.push("range");
        return db.weights;
    },
    // get_weight_trends' one full-history read.
    getAllWeight: async () => {
        db.weightReads.push("all");
        return db.weights;
    },
    // get_goal_progress's standing weight metric: the newest staged entry.
    getLatestWeight: async () => db.weights.at(-1) ?? null,
    insertMeal: async (_userId: string, input: Record<string, unknown>) => {
        db.inserted.push(input);
        const { items, ...row } = input;
        const saved = storedMeal({
            ...row,
            ...partnerTextMark(input.saved_meal_id),
        });
        if (Array.isArray(items))
            db.mealItems.set(saved.id, items as MealItemValues[]);
        db.meals = [saved];
        return { meal: saved, deduplicated: db.dedupe };
    },
    updateMeal: async (
        _userId: string,
        id: string,
        fields: Record<string, unknown>,
        guard?: Record<string, unknown>,
    ) => {
        if (db.failWith) throw db.failWith;
        db.mealUpdateGuards.push(guard);
        // Mirrors the real guarded write: a concurrent edit (staged in
        // db.concurrentMealEdit, applied between the caller's read and this
        // write) that moves any guarded column or label makes it write nothing
        // and throw SnapshotConflictError.
        const current = db.meals.find((m) => m.id === id);
        if (current && db.concurrentMealEdit) {
            const edit = db.concurrentMealEdit;
            Object.assign(
                current,
                typeof edit === "function" ? edit(current) : edit,
            );
            if (!db.concurrentEditPersists) db.concurrentMealEdit = null;
        }
        if (current && guard && storedMoved(current, guard))
            throw new realSupabase.SnapshotConflictError(id);
        db.mealUpdates.push(fields);
        const saved = storedMeal({
            ...fields,
            id,
            // No edit clears the mark.
            added_by_partner: current?.added_by_partner,
        });
        db.meals = [saved];
        return saved;
    },
    insertWater: async (_userId: string, input: Record<string, unknown>) => {
        db.waterInserted.push(input);
        return {
            entry: {
                id: WATER_ID,
                user_id: "u1",
                amount_ml: (input.amount_ml as number) ?? 0,
                logged_at:
                    (input.logged_at as string | undefined) ??
                    "2026-08-07T00:00:00.000Z",
                notes: (input.notes as string | undefined) ?? null,
                created_at: "2026-08-07T00:00:00.000Z",
                idempotency_key: null,
            } as WaterEntry,
            deduplicated: db.dedupe,
        };
    },
    insertWeight: async (_userId: string, input: Record<string, unknown>) => {
        db.weightInserted.push(input);
        return {
            entry: {
                id: WEIGHT_ID,
                user_id: "u1",
                weight_g: (input.weight_g as number) ?? 0,
                logged_at:
                    (input.logged_at as string | undefined) ??
                    "2026-08-07T00:00:00.000Z",
                notes: (input.notes as string | undefined) ?? null,
                created_at: "2026-08-07T00:00:00.000Z",
                idempotency_key: null,
            } as WeightEntry,
            deduplicated: db.dedupe,
        };
    },
    updateWeight: async (
        _userId: string,
        id: string,
        fields: Record<string, unknown>,
    ) => {
        db.weightUpdates.push(fields);
        return {
            id,
            user_id: "u1",
            weight_g: (fields.weight_g as number | undefined) ?? 70_000,
            logged_at:
                (fields.logged_at as string | undefined) ??
                "2026-08-07T00:00:00.000Z",
            notes: (fields.notes as string | undefined) ?? null,
            created_at: "2026-08-07T00:00:00.000Z",
            idempotency_key: null,
        } as WeightEntry;
    },
    deleteMeal: async (_userId: string, id: string) => {
        db.deleteCalls += 1;
        if (db.failWith) throw db.failWith;
        const before = db.meals.length;
        db.meals = db.meals.filter((m) => m.id !== id);
        return db.meals.length < before;
    },
    deleteWater: async (_userId: string, id: string) => {
        db.deleteCalls += 1;
        return db.rowIds.delete(id);
    },
    insertActiveCalories: async (
        _userId: string,
        input: Record<string, unknown>,
    ) => {
        db.activeInserted.push(input);
        return {
            entry: {
                id: ACTIVE_ID,
                user_id: "u1",
                kcal: input.kcal as number,
                credit_pct: input.credit_pct as number,
                logged_at:
                    (input.logged_at as string | undefined) ??
                    "2026-08-07T00:00:00.000Z",
                notes: (input.notes as string | undefined) ?? null,
                created_at: "2026-08-07T00:00:00.000Z",
                idempotency_key: null,
            } as actualSupabase.ActiveCaloriesEntry,
            deduplicated: db.dedupe,
        };
    },
    getActivityInRange: async () => {
        if (db.activityReadError) throw db.activityReadError;
        return db.activeEntries;
    },
    getAllActiveCalories: async () => db.activeEntries,
    deleteActiveCalories: async (_userId: string, id: string) => {
        db.deleteCalls += 1;
        return db.rowIds.delete(id);
    },
    activityCreditPctFromProfile: (profile: actualSupabase.Profile | null) =>
        realSupabase.activityCreditPctFromProfile(profile),
    deleteWeight: async (_userId: string, id: string) => {
        db.deleteCalls += 1;
        return db.rowIds.delete(id);
    },
    insertBodyMeasurement: async (
        _userId: string,
        input: Record<string, unknown>,
    ) => {
        db.measurementInserted.push(input);
        const defined = Object.fromEntries(
            Object.entries(input).filter(([, v]) => v !== undefined),
        ) as Partial<BodyMeasurementEntry>;
        return {
            entry: measurementRow({ ...defined, idempotency_key: null }),
            deduplicated: db.dedupe,
        };
    },
    getBodyMeasurementsInRange: async (
        _userId: string,
        s: string,
        e: string,
        tz: string,
        kind?: string,
    ) => {
        db.measurementRangeArgs.push({ s, e, tz, kind });
        return kind
            ? db.measurements.filter((m) => m.kind === kind)
            : db.measurements;
    },
    getBodyMeasurement: async (_userId: string, id: string) =>
        db.measurements.find((m) => m.id === id) ?? null,
    updateBodyMeasurement: async (
        _userId: string,
        id: string,
        fields: Record<string, unknown>,
    ) => {
        db.measurementUpdates.push(fields);
        const current = db.measurements.find((m) => m.id === id);
        if (!current)
            throw new ToolError(`No body measurement found with id ${id}.`);
        const defined = Object.fromEntries(
            Object.entries(fields).filter(([, v]) => v !== undefined),
        ) as Partial<BodyMeasurementEntry>;
        return { ...current, ...defined };
    },
    deleteBodyMeasurement: async (_userId: string, id: string) => {
        db.deleteCalls += 1;
        return db.rowIds.delete(id);
    },
    getPreferredLengthUnit: async () =>
        db.profile?.preferred_length_unit ?? null,
    getAllBodyMeasurements: async () => [],
    insertSleep: async (_userId: string, input: actualSupabase.SleepInput) => {
        const existing = db.sleep.find(
            (s) => s.sleep_date === input.sleep_date,
        );
        if (existing)
            return {
                entry: existing,
                outcome: isSameSleep(existing, input) ? "same" : "conflict",
            };
        const entry = sleepRow({
            ...input,
            bed_time: input.bed_time ?? null,
            wake_time: input.wake_time ?? null,
            notes: input.notes ?? null,
        });
        db.sleep.push(entry);
        return { entry, outcome: "logged" };
    },
    getSleepInRange: async (_userId: string, s: string, e: string) => {
        db.sleepRangeArgs.push([s, e]);
        return db.sleep.filter((r) => r.sleep_date >= s && r.sleep_date <= e);
    },
    deleteSleep: async (_userId: string, id: string) => {
        db.deleteCalls += 1;
        const before = db.sleep.length;
        db.sleep = db.sleep.filter((r) => r.id !== id);
        return db.sleep.length < before;
    },
    getAllSleep: async () => db.sleep,
    countMeals: async () => db.meals.length,
    existingIdempotencyKeys: async () => new Set<string>(),
    existingMealIds: async (_userId: string, ids: string[]) =>
        new Set(ids.filter((id) => db.meals.some((m) => m.id === id))),
    getPreferredWeightUnit: async () =>
        db.profile?.preferred_weight_unit ?? null,
    upsertNutritionGoals: async (
        _userId: string,
        patch: Record<string, unknown>,
    ) => {
        db.goals = {
            ...goals(),
            rebalance: db.goals?.rebalance,
            rebalance_version: crypto.randomUUID(),
            ...patch,
        } as NutritionGoals;
        // The real function throws its history ToolError after the goal is
        // saved, so the stub saves first too.
        if (db.goalsHistoryFailure) throw db.goalsHistoryFailure;
        return db.goals;
    },
    upsertProfile: async (userId: string, patch: Record<string, unknown>) => {
        db.profilePatches.push(patch);
        db.profile = {
            ...(db.profile ?? { ...PROFILE_BASE, user_id: userId }),
            ...patch,
        } as actualSupabase.Profile;
        return db.profile;
    },
    // Ingredients and saved meals (the store functions behind the saved-meal
    // tools). Each mirrors the real contract: the name is unique per user,
    // deleting a saved meal unlinks the meals logged from it, and a missing
    // row is null or a ToolError the way the real functions report it.
    searchMeals: async () => db.searchResults,
    getMealItems: async (_userId: string, ids: string[]) => {
        if (db.mealItemsFailure) throw db.mealItemsFailure;
        return new Map(
            ids
                .filter((id) => db.mealItems.has(id))
                .map((id) => [id, db.mealItems.get(id)!]),
        );
    },
    countMealItems: async (_userId: string, id: string) =>
        db.mealItems.get(id)?.length ?? 0,
    // The provenance reader, served from the staged food_cache rows: a miss is
    // null, as the real reader reports it.
    getCachedFoodRecord: async (source: string, id: string) => {
        db.foodCacheReads.push(`${source}:${id}`);
        return db.foodRecords.get(`${source}:${id}`) ?? null;
    },
    getMealById: async (_userId: string, id: string) => {
        db.storedMealReads += 1;
        return db.meals.find((m) => m.id === id) ?? null;
    },
    replaceMealItems: async (
        _userId: string,
        id: string,
        fields: Record<string, unknown>,
        items: MealItemValues[],
    ) => {
        const current = db.meals.find((m) => m.id === id);
        if (!current) throw new ToolError(`No meal found with id ${id}.`);
        db.itemReplacements.push({ id, fields, items });
        db.mealItems.set(id, items);
        const saved = storedMeal({ ...current, ...fields, id });
        db.meals = db.meals.map((m) => (m.id === id ? saved : m));
        return saved;
    },
    createSavedMeal: async (
        userId: string,
        input: Record<string, unknown>,
        items: MealItemValues[],
    ) => {
        const name = input.name as string;
        const taken = db.savedMeals.find(
            (s) => s.name.toLowerCase() === name.toLowerCase(),
        );
        if (taken) throw new realSupabase.SavedMealNameTaken(taken.id);
        db.savedMealWrites.push({ input, items });
        const row = savedMealRow({
            id: savedMealId(db.savedMeals.length + 1),
            user_id: userId,
            name,
            description: input.description as string,
            meal_type: (input.meal_type as string | null) ?? null,
            // Every nutrient, as insert_saved_meal stores it, so a handler
            // that dropped one on the way would show in the reply.
            ...Object.fromEntries(
                MEAL_NUTRIENT_KEYS.map((k) => [
                    k,
                    (input[k] as number | null | undefined) ?? null,
                ]),
            ),
            nutrient_sources:
                (input.nutrient_sources as SavedMealWithItems["nutrient_sources"]) ??
                null,
            source_detail:
                (input.source_detail as SavedMealWithItems["source_detail"]) ??
                null,
            items,
            ...(input.added_by_partner === true
                ? { added_by_partner: true }
                : {}),
        });
        db.savedMeals.push(row);
        return row;
    },
    getSavedMeals: async (
        _userId: string,
        opts: { nameContains?: string } = {},
    ) =>
        db.savedMeals
            .filter(
                (s) =>
                    !opts.nameContains ||
                    s.name
                        .toLowerCase()
                        .includes(opts.nameContains.trim().toLowerCase()),
            )
            .sort((a, b) =>
                a.name.toLowerCase().localeCompare(b.name.toLowerCase()),
            ),
    getSavedMeal: async (_userId: string, id: string) =>
        db.savedMeals.find((s) => s.id === id) ?? null,
    findSavedMealsByName: async (_userId: string, name: string) =>
        db.savedMeals.filter(
            (s) => s.name.toLowerCase() === name.trim().toLowerCase(),
        ),
    countSavedMeals: async () => db.savedMeals.length,
    searchSavedMeals: async (_userId: string, queries: string[]) => {
        const saved = db.savedMeals
            .filter((s) =>
                queries.some((q) =>
                    [s.name, s.description, ...s.items.map((i) => i.name)].some(
                        (text) => text.toLowerCase().includes(q.toLowerCase()),
                    ),
                ),
            )
            .map((s) => ({
                id: s.id,
                name: s.name,
                description: s.description,
                meal_type: s.meal_type,
                calories: s.calories,
                protein_g: s.protein_g,
                carbs_g: s.carbs_g,
                fat_g: s.fat_g,
                item_count: s.items.length,
            }));
        return { saved, total: saved.length };
    },
    updateSavedMeal: async (
        _userId: string,
        id: string,
        fields: Record<string, unknown>,
        items: MealItemValues[] | null,
    ) => fakeUpdateSavedMeal(id, fields, items),
    // The totals path's guarded write: the same row update, refused (as the
    // real one is) when the stored row no longer holds the guard.
    updateSavedMealIfUnchanged: async (
        _userId: string,
        id: string,
        fields: Record<string, unknown>,
        guard: Record<string, unknown>,
    ) => {
        const current = db.savedMeals.find((s) => s.id === id);
        if (!current) return null;
        if (db.concurrentSavedMealEdit) {
            const edit = db.concurrentSavedMealEdit;
            Object.assign(
                current,
                typeof edit === "function" ? edit(current) : edit,
            );
            if (!db.concurrentEditPersists) db.concurrentSavedMealEdit = null;
        }
        if (storedMoved(current, guard))
            throw new realSupabase.SnapshotConflictError(id);
        return fakeUpdateSavedMeal(id, fields, null);
    },
    // Planned meals: the store behind the meal-plan tools. A confirm moves the
    // plan into the meals the other stubs read, as the rpc does.
    createPlannedMeal: async (
        userId: string,
        input: Record<string, unknown>,
        items: MealItemValues[],
    ) => {
        // insert_planned_meal counts under a per-user lock and refuses at the cap.
        if (db.plannedMeals.length >= MAX_PLANNED_MEALS_PER_USER)
            throw new realSupabase.PlannedMealLimitError();
        const row = fakePlannedMeal(userId, input, items);
        db.plannedMeals.push(row);
        return row;
    },
    getPlannedMealsInRange: async (_userId: string, s: string, e: string) => {
        db.plannedRangeArgs.push([s, e]);
        return db.plannedMeals;
    },
    getPlannedMeal: async (_userId: string, id: string) =>
        db.plannedMeals.find((p) => p.id === id) ?? null,
    countPlannedMeals: async () =>
        db.plannedCountSeen ?? db.plannedMeals.length,
    summarizePlannedMealsBefore: async (_userId: string, beforeUtc: string) => {
        const past = db.plannedMeals
            .map((p) => p.planned_for)
            .filter((at) => Date.parse(at) < Date.parse(beforeUtc))
            .sort((a, b) => Date.parse(a) - Date.parse(b));
        return {
            count: past.length,
            earliest: past[0] ?? null,
            latest: past.at(-1) ?? null,
        };
    },
    updatePlannedMeal: async (
        _userId: string,
        id: string,
        fields: Record<string, unknown>,
    ) => {
        const current = db.plannedMeals.find((p) => p.id === id);
        if (!current) return null;
        const next = {
            ...current,
            ...Object.fromEntries(
                Object.entries(fields).filter(([, v]) => v !== undefined),
            ),
        };
        db.plannedMeals = db.plannedMeals.map((p) => (p.id === id ? next : p));
        return next;
    },
    deletePlannedMeal: async (_userId: string, id: string) => {
        const current = db.plannedMeals.find((p) => p.id === id);
        if (!current) return null;
        db.plannedMeals = db.plannedMeals.filter((p) => p.id !== id);
        return current;
    },
    confirmPlannedMeal: async (
        userId: string,
        id: string,
        input: Record<string, unknown>,
    ) => {
        const plan = db.plannedMeals.find((p) => p.id === id);
        if (!plan) return null;
        db.plannedMeals = db.plannedMeals.filter((p) => p.id !== id);
        db.confirmed.push(input);
        // The real rpc dedupes on the key confirmPlannedMeal derives, which
        // is scoped to the plan's id: mirror that so a test can tell two
        // identical plans apart from a repeat of one.
        const key = realSupabase.plannedMealIdempotencyKey(userId, id);
        const repeat = confirmedPlanKeys.has(key);
        confirmedPlanKeys.add(key);
        const { items, ...row } = input;
        const saved = storedMeal({
            ...row,
            // The rpc takes it from the plan, never from its caller. A match
            // with a meal already logged hands that row back, mark or none.
            ...(!db.dedupe && (plan.added_by_partner || plan.partner_text)
                ? { added_by_partner: true }
                : {}),
        });
        if (Array.isArray(items) && items.length > 0)
            db.mealItems.set(saved.id, items as MealItemValues[]);
        db.meals = [saved];
        return { meal: saved, deduplicated: db.dedupe || repeat };
    },
    // The meal-planning partner: the pairing, the partner's plan, and the two
    // writes onto it. The invite functions are the web page's, not a tool's.
    getPartner: async () => {
        if (db.partnerReadFails)
            throw new Error("Failed to get partner: timeout");
        return db.partner;
    },
    getPartnerTimezone: async () =>
        db.partner
            ? { tz: db.partnerTz ?? "UTC", saved: db.partnerTz !== null }
            : null,
    getPartnerMealPlan: async (_userId: string, s: string, e: string) => {
        if (!db.partner) return null;
        db.partnerRangeArgs.push([s, e]);
        return {
            partner: db.partner,
            tz: db.partnerTz ?? "UTC",
            tz_saved: db.partnerTz !== null,
            planned: db.partnerPlans,
            goals: db.partnerGoals,
        };
    },
    createPartnerPlannedMeals: async (
        userId: string,
        partnerId: string,
        drafts: (typeof db.partnerWrites)[number],
    ) => {
        if (db.partner?.partnerId !== partnerId)
            throw new realSupabase.NoPartnerError();
        if (drafts.own && db.plannedMeals.length >= MAX_PLANNED_MEALS_PER_USER)
            throw new realSupabase.PlannedMealLimitError();
        if (db.partnerPlans.length >= MAX_PLANNED_MEALS_PER_USER)
            throw new realSupabase.PartnerPlannedMealLimitError();
        db.partnerWrites.push(drafts);
        const own = drafts.own
            ? fakePlannedMeal(userId, { ...drafts.own.meal }, drafts.own.items)
            : null;
        if (own) db.plannedMeals.push(own);
        const { meal, items } = drafts.partner;
        const partner = partnerPlanRow({
            id: savedMealId(0xd00 + db.partnerPlans.length + 1),
            planned_for: meal.planned_for,
            meal_type: meal.meal_type,
            description: meal.description,
            ...Object.fromEntries(
                MEAL_NUTRIENT_KEYS.map((k) => [k, meal[k] ?? null]),
            ),
            items,
            added_by_me: true,
        });
        db.partnerPlans.push(partner);
        return { own, partner };
    },
    deletePartnerPlannedMeal: async (_userId: string, id: string) => {
        const current = db.partnerPlans.find(
            (p) => p.id === id && p.added_by_me,
        );
        if (!db.partner || !current) return null;
        db.partnerPlans = db.partnerPlans.filter((p) => p.id !== id);
        return { ...current, items: [] };
    },
    deleteSavedMeal: async (_userId: string, id: string) => {
        const current = db.savedMeals.find((s) => s.id === id);
        if (!current) return null;
        db.savedMeals = db.savedMeals.filter((s) => s.id !== id);
        // Logged meals keep their values; only the link goes (the foreign key
        // is on delete set null).
        db.meals = db.meals.map((m) =>
            m.saved_meal_id === id ? { ...m, saved_meal_id: null } : m,
        );
        return current;
    },
}));

afterAll(() => {
    mock.module("./supabase.js", () => realSupabase);
});

beforeEach(() => {
    db.profile = { ...PROFILE_BASE };
    db.sameDayMeals = [];
    db.goals = null;
    db.healthSyncLink = null;
    db.healthSyncSentThrough = null;
    db.storedMealReads = 0;
    db.mealUpdateGuards = [];
    db.concurrentMealEdit = null;
    db.concurrentSavedMealEdit = null;
    db.concurrentEditPersists = false;
    db.mealItems = new Map();
    db.mealItemsFailure = null;
    db.itemReplacements = [];
    db.savedMeals = [];
    db.savedMealWrites = [];
    db.savedMealUpdates = [];
    db.plannedMeals = [];
    db.plannedCountSeen = null;
    db.plannedRangeArgs = [];
    db.confirmed = [];
    db.partner = null;
    db.partnerReadFails = false;
    db.partnerTz = "UTC";
    db.partnerGoals = null;
    db.partnerPlans = [];
    db.partnerRangeArgs = [];
    db.partnerWrites = [];
    confirmedPlanKeys.clear();
    db.searchResults = [];
    db.foodRecords = new Map();
    db.foodCacheReads = [];
    db.meals = [];
    db.priorMeals = [];
    db.rebalanceReadError = null;
    db.beforeRebalanceSave = null;
    db.mealRangeArgs = [];
    db.goalsHistory = [];
    db.goalsHistoryReads = 0;
    db.mealsBefore = false;
    db.mealsBeforeArgs = [];
    db.water = [];
    db.waterByDate = [];
    db.weights = [];
    db.weightReads = [];
    db.inserted = [];
    db.mealUpdates = [];
    db.waterInserted = [];
    db.activeEntries = [];
    db.activityReadError = null;
    db.activeInserted = [];
    db.weightInserted = [];
    db.weightUpdates = [];
    db.measurements = [];
    db.measurementInserted = [];
    db.measurementUpdates = [];
    db.measurementRangeArgs = [];
    db.sleep = [];
    db.sleepRangeArgs = [];
    db.profilePatches = [];
    db.rowIds = new Set<string>();
    db.analyticsRows = [];
    db.accountWipes = 0;
    db.profileReads = [];
    db.failWith = null;
    db.goalsHistoryFailure = null;
    db.deleteCalls = 0;
    db.dedupe = false;
});

registerMealSuites();
registerNutrientSuites();
registerSavedMealSuites();
registerToolGroupSuites();
registerPlannedMealSuites();
registerPartnerSuites();
registerGoalSuites();
registerMetricSuites();
registerInsightSuites();
registerFoodSuites();
registerProtocolSuites();

function rebalanceInputs(start: string) {
    return {
        start,
        meals: [...db.priorMeals, ...db.meals],
        activity: db.activeEntries,
        history: db.goalsHistory,
    };
}
