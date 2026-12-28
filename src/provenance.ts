// Where each nutrient value came from: verification of a claimed food record,
// precedence between sources, the merge and derivation rules the write paths
// apply, parsing of stored maps, and the model-facing and widget-facing shapes.
//
// Pure on purpose: no Supabase, no Hono, no mcp.ts import. The one runtime
// dependency is ToolError. The cache reads live in src/supabase.ts, and this
// module only receives the records they return. The server decides every label:
// a model's claim (food_ref) is checked against the stored record, and a value
// that does not match within tolerance is labelled "estimate", never the
// claimed source.
//
// Storage shape (supabase/migrations/20261010160000_nutrient_sources.sql):
//   nutrient_sources  { [nutrient]: { s, ref? } | { s: "mixed", parts } }
//   source_detail     { "usda:<id>" | "openfoodfacts:<barcode>": { name, ... } }
// Only nutrients that have a value get an entry. NULL means no provenance was
// recorded, and such a row is never back-labelled.

import { ToolError } from "./errors.js";
import type { FoodResult } from "./foods.js";
import type { MealNutrientKey } from "./meal-items.js";
import type { UsdaRecord } from "./usda-record.js";

/** The nutrient keys in storage order. Kept here rather than imported from
 * meal-items.ts so this module has no runtime edge into the import layer;
 * provenance.test.ts pins it equal to MEAL_NUTRIENT_KEYS. */
export const PROVENANCE_NUTRIENT_KEYS = [
    "calories",
    "protein_g",
    "carbs_g",
    "fat_g",
    "saturated_fat_g",
    "trans_fat_g",
    "fiber_g",
    "sugar_g",
    "added_sugar_g",
    "alcohol_g",
    "caffeine_mg",
    "sodium_mg",
] as const satisfies readonly MealNutrientKey[];

/** Tolerances for "the logged value matches the record for the amount given".
 * One formula per unit: the larger of the absolute figure and the relative
 * share of the expected value. Grams use 0.5 g, which is what a label rounds
 * to; calories and the milligram nutrients have their own absolute floors. */
export const TOLERANCE = {
    /** g: macros, fat parts, sugars, fiber, alcohol. */
    grams: 0.5,
    /** kcal. */
    kcal: 1,
    /** mg: caffeine and sodium. */
    mg: 1,
    /** Share of the expected value, applied when it exceeds the absolute floor. */
    relative: 0.01,
} as const;

/** Largest amount_g a food_ref may declare: the item ceiling in
 * src/meal-items.ts (MAX_ITEM_AMOUNT). */
export const MAX_FOOD_REF_GRAMS = 100_000;
/** Largest servings a food_ref may declare: MAX_SERVINGS in src/meal-items.ts. */
export const MAX_FOOD_REF_SERVINGS = 20;
/** Longest name kept in source_detail. */
export const MAX_SOURCE_NAME_CHARS = 200;
/** Longest name a widget receives in _meta (name truncated, nothing else). */
export const META_NAME_CHARS = 60;

/** A source a value can be verified against. */
export type RecordSource = "usda" | "openfoodfacts";
/** Every label a stored tag may carry. */
export type NutrientSource = RecordSource | "user" | "estimate";

/** One nutrient's label. `ref` is the fdcId or the barcode, for a verified
 * record. */
export interface SourceTag {
    s: NutrientSource;
    ref?: string;
}

/** A meal-level label derived from its items: the share of the total each
 * source contributed, in whole percent, summing to 100. */
export interface MixedTag {
    s: "mixed";
    parts: { s: NutrientSource; share: number }[];
}

export type NutrientTag = SourceTag | MixedTag;

/** A row's nutrient_sources: only nutrients that have a value appear. */
export type NutrientSources = Partial<Record<MealNutrientKey, NutrientTag>>;

/** What a stored tag points at. `amount_g` or `servings` is what the value was
 * scaled by, so the tag can be explained later (the export, the widget). */
export interface SourceDetailEntry {
    name: string;
    data_type?: string;
    amount_g?: number;
    servings?: number;
    fetched_at?: string;
}

/** A row's source_detail, keyed "usda:<fdcId>" or "openfoodfacts:<barcode>". */
export type SourceDetail = Record<string, SourceDetailEntry>;

/** A nutrient value set, as the write paths see it. */
export type LoggedValues = Partial<Record<MealNutrientKey, number | null>>;

/** What a caller claims a value came from: a record id and the amount it was
 * scaled by. `amount_g` for a per-100 g record, `servings` for a per-serving
 * one. Parsed by parseFoodRef, which is where its bounds are checked. */
export interface FoodRef {
    source: RecordSource;
    id: string;
    amount_g?: number;
    servings?: number;
}

/** A cached record in the shape verification needs, whichever source it came
 * from. `values` is in the record's own basis: per 100 g, or per serving. */
export interface ReferenceRecord {
    source: RecordSource;
    id: string;
    name: string;
    data_type: string | null;
    basis: "per_100g" | "per_serving";
    values: LoggedValues;
    /** OFF's "~" modifier: added sugar estimated from the ingredients, so it
     * can never verify as openfoodfacts. */
    added_sugar_estimated: boolean;
    /** True when the record's serving label is "100 g". Its values are per 100 g
     * whichever way they were normalized, so a servings declaration means
     * servings of 100 g each. */
    serving_is_100g?: boolean;
    fetched_at: string | null;
}

const CATEGORY = "food_ref_invalid" as const;

/** A food_ref refusal. Messages that quote the caller's id go to the caller;
 * the runtime log gets `logText` instead, since an id is a record reference
 * that must not reach the log (src/log-privacy.test.ts). */
function refuse(message: string, logText?: string): ToolError {
    return new ToolError(message, { category: CATEGORY, logText });
}

const RECORD_SOURCES: readonly RecordSource[] = ["usda", "openfoodfacts"];
const NUTRIENT_SOURCES: readonly NutrientSource[] = [
    "usda",
    "openfoodfacts",
    "user",
    "estimate",
];

/** The record id of a food_ref as text, or a refusal when it cannot be an id of
 * that source. */
function parseRecordId(source: RecordSource, raw: unknown): string {
    const id = typeof raw === "number" ? String(raw) : raw;
    if (typeof id !== "string") {
        throw refuse(`food_ref ${source} needs an id.`);
    }
    if (source === "usda" && !/^[1-9]\d{0,9}$/.test(id)) {
        throw refuse(
            `food_ref usda id ${id} is not a FoodData Central id.`,
            "food_ref usda id is not a FoodData Central id.",
        );
    }
    if (source === "openfoodfacts" && !/^\d{8,14}$/.test(id)) {
        throw refuse(
            `food_ref openfoodfacts id ${id} is not a barcode (8 to 14 digits).`,
            "food_ref openfoodfacts id is not a barcode (8 to 14 digits).",
        );
    }
    return id;
}

/** One of a food_ref's two amounts: undefined when it was not sent, refused
 * when it is not a number above 0 and at most `max`. */
function parseRefAmount(
    field: "amount_g" | "servings",
    value: unknown,
    max: number,
): number | undefined {
    if (value === undefined) return undefined;
    if (!isPositive(value) || value > max) {
        throw refuse(`food_ref ${field} must be above 0 and at most ${max}.`);
    }
    return value;
}

/**
 * Parse a caller's food_ref, or throw food_ref_invalid. Bounds live here, not
 * in the input schema, so a bad reference is named in the tool's text.
 *
 * usda takes `amount_g` alone. openfoodfacts takes exactly one of `servings`
 * (a per-serving product) or `amount_g` (a per-100 g product); which one fits is
 * only known from the stored record, so the basis check is in verifyFoodRef.
 */
export function parseFoodRef(raw: unknown): FoodRef {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw refuse(
            "food_ref needs a source (usda or openfoodfacts) and an id.",
        );
    }
    const r = raw as Record<string, unknown>;
    if (!RECORD_SOURCES.includes(r.source as RecordSource)) {
        throw refuse("food_ref source must be usda or openfoodfacts.");
    }
    const source = r.source as RecordSource;
    const id = parseRecordId(source, r.id);
    const amount = parseRefAmount("amount_g", r.amount_g, MAX_FOOD_REF_GRAMS);
    const servings = parseRefAmount(
        "servings",
        r.servings,
        MAX_FOOD_REF_SERVINGS,
    );

    if (source === "usda") {
        if (amount === undefined) {
            throw refuse(
                `food_ref usda ${id} needs amount_g, the grams the values are for.`,
                "food_ref usda needs amount_g, the grams the values are for.",
            );
        }
        if (servings !== undefined) {
            throw refuse(
                `food_ref usda ${id} takes amount_g, not servings.`,
                "food_ref usda takes amount_g, not servings.",
            );
        }
        return { source, id, amount_g: amount };
    }
    if ((amount === undefined) === (servings === undefined)) {
        throw refuse(
            `food_ref openfoodfacts ${id} needs exactly one of servings or amount_g.`,
            "food_ref openfoodfacts needs exactly one of servings or amount_g.",
        );
    }
    return {
        source: "openfoodfacts",
        id,
        ...(amount !== undefined ? { amount_g: amount } : {}),
        ...(servings !== undefined ? { servings } : {}),
    };
}

/** A food_ref on a meal that also carries items is refused: the reference
 * belongs on each item, where its grams are. */
export function assertFoodRefPlacement(
    hasItems: boolean,
    hasRef: boolean,
): void {
    if (hasItems && hasRef) {
        throw refuse(
            "food_ref goes on each item when the meal has items; a meal-level food_ref cannot sit beside items.",
        );
    }
}

/** A record from an Open Food Facts FoodResult. The basis comes from the
 * serving label: "100 g" is what normalizeOFFProduct writes when the product
 * has no per-serving figures, and every other label means the values are per
 * serving. Null when there is no usable serving label (the record cannot say
 * what its values are for, so it cannot verify anything). */
export function referenceFromFood(
    food: FoodResult,
    barcode: string,
    fetchedAt: string | null,
): ReferenceRecord | null {
    if (typeof food.serving !== "string") return null;
    return {
        source: "openfoodfacts",
        id: barcode,
        name: food.name,
        data_type: null,
        basis: food.serving === "100 g" ? "per_100g" : "per_serving",
        serving_is_100g: food.serving === "100 g",
        values: {
            calories: food.calories,
            protein_g: food.protein_g,
            carbs_g: food.carbs_g,
            fat_g: food.fat_g,
            saturated_fat_g: food.saturated_fat_g ?? null,
            trans_fat_g: food.trans_fat_g ?? null,
            fiber_g: food.fiber_g,
            sugar_g: food.sugar_g,
            added_sugar_g: food.added_sugar_g ?? null,
            alcohol_g: food.alcohol_g,
            sodium_mg: food.sodium_mg ?? null,
        },
        added_sugar_estimated: food.added_sugar_estimated === true,
        fetched_at: fetchedAt,
    };
}

/** A record from a normalized USDA payload. Values are per 100 g. */
export function referenceFromUsda(
    record: UsdaRecord,
    fetchedAt: string | null,
): ReferenceRecord {
    return {
        source: "usda",
        id: String(record.fdc_id),
        name: record.name,
        data_type: record.data_type,
        basis: "per_100g",
        values: { ...record.per100g },
        added_sugar_estimated: false,
        fetched_at: fetchedAt,
    };
}

/** The absolute floor and the relative share a logged value may differ from
 * the record by. max(floor, share × expected), so a large value gets room
 * proportional to its size and a small one keeps the label's rounding. */
export function toleranceFor(key: MealNutrientKey, expected: number): number {
    const floor =
        key === "calories"
            ? TOLERANCE.kcal
            : key === "caffeine_mg" || key === "sodium_mg"
              ? TOLERANCE.mg
              : TOLERANCE.grams;
    return Math.max(floor, TOLERANCE.relative * Math.abs(expected));
}

/** The factor that turns a record's values into values for the amount the
 * caller declared. Throws food_ref_invalid when the declared basis does not
 * match the record's: a per-100 g record needs amount_g, a per-serving record
 * needs servings. */
export function basisFactor(ref: FoodRef, record: ReferenceRecord): number {
    if (record.basis === "per_100g") {
        if (ref.servings !== undefined) {
            // A "100 g" serving is 100 g, so servings count directly.
            if (record.serving_is_100g) return ref.servings;
            throw refuse(
                `${ref.source} ${ref.id} is stored per 100 g; give amount_g, not servings.`,
                `${ref.source} record is stored per 100 g; servings do not fit it.`,
            );
        }
        if (ref.amount_g === undefined) {
            throw refuse(
                `${ref.source} ${ref.id} is stored per 100 g; give amount_g.`,
                `${ref.source} record is stored per 100 g; amount_g is needed.`,
            );
        }
        return ref.amount_g / 100;
    }
    if (ref.amount_g !== undefined) {
        throw refuse(
            `${ref.source} ${ref.id} is stored per serving; give servings, not amount_g.`,
            `${ref.source} record is stored per serving; amount_g does not fit it.`,
        );
    }
    if (ref.servings === undefined) {
        throw refuse(
            `${ref.source} ${ref.id} is stored per serving; give servings.`,
            `${ref.source} record is stored per serving; servings is needed.`,
        );
    }
    return ref.servings;
}

/**
 * The nutrients a record verifies for the logged values. A key counts only when
 * the logged value is present, the record carries a value for that key, the
 * record's value scaled to the declared amount matches within toleranceFor, and
 * the key is not an estimated added-sugar figure. An absent or null record value
 * verifies nothing: a source that does not report a nutrient cannot be the
 * source of it.
 */
export function verifiedKeys(
    ref: FoodRef,
    record: ReferenceRecord,
    logged: LoggedValues,
): Set<MealNutrientKey> {
    const factor = basisFactor(ref, record);
    const out = new Set<MealNutrientKey>();
    for (const key of PROVENANCE_NUTRIENT_KEYS) {
        const value = logged[key];
        const per = record.values[key];
        if (value == null || per == null) continue;
        if (key === "added_sugar_g" && record.added_sugar_estimated) continue;
        const expected = per * factor;
        if (Math.abs(value - expected) <= toleranceFor(key, expected)) {
            out.add(key);
        }
    }
    return out;
}

/** The source_detail key a record's tags point at. */
export function detailKey(source: RecordSource, id: string): string {
    return `${source}:${id}`;
}

/** The detail entry for one record, names cut to the stored length. */
function detailEntry(ref: FoodRef, record: ReferenceRecord): SourceDetailEntry {
    const entry: SourceDetailEntry = {
        name: record.name.slice(0, MAX_SOURCE_NAME_CHARS),
    };
    if (record.data_type !== null) entry.data_type = record.data_type;
    if (ref.amount_g !== undefined) entry.amount_g = ref.amount_g;
    if (ref.servings !== undefined) entry.servings = ref.servings;
    if (record.fetched_at !== null) entry.fetched_at = record.fetched_at;
    return entry;
}

/** The inputs of one row's provenance: its logged values, the food_ref the
 * caller sent with them (and the record the caller's cache read found for it,
 * or null), and the nutrients the user said they stated. */
export interface ProvenanceInput {
    values: LoggedValues;
    ref?: { ref: FoodRef; record: ReferenceRecord | null };
    userStated?: readonly MealNutrientKey[];
}

/**
 * Labels every nutrient of one row, in precedence order: a verified record,
 * then the user's own figure (user_stated), then estimate. A nutrient with no
 * value gets no entry.
 *
 * Throws food_ref_invalid when a record is present and the declared basis does
 * not match it (verifiedKeys). With no record (a cache miss) nothing verifies
 * and the write still succeeds with estimates.
 */
export function resolveNutrientSources(input: ProvenanceInput): {
    sources: NutrientSources;
    detail: SourceDetail | null;
} {
    const verified =
        input.ref?.record != null
            ? verifiedKeys(input.ref.ref, input.ref.record, input.values)
            : new Set<MealNutrientKey>();
    const stated = new Set<MealNutrientKey>(input.userStated ?? []);
    const sources: NutrientSources = {};
    const detail: SourceDetail = {};
    for (const key of PROVENANCE_NUTRIENT_KEYS) {
        if (input.values[key] == null) continue;
        if (verified.has(key) && input.ref?.record) {
            const { ref, record } = input.ref;
            sources[key] = { s: ref.source, ref: ref.id };
            detail[detailKey(ref.source, ref.id)] = detailEntry(ref, record);
        } else if (stated.has(key)) {
            sources[key] = { s: "user" };
        } else {
            sources[key] = { s: "estimate" };
        }
    }
    return {
        sources,
        detail: Object.keys(detail).length > 0 ? detail : null,
    };
}

/** The detail keys the tags of a source map point at. */
function referencedDetailKeys(sources: NutrientSources): Set<string> {
    const keys = new Set<string>();
    for (const tag of Object.values(sources)) {
        if (!tag || tag.s === "mixed") continue;
        if (tag.s === "usda" || tag.s === "openfoodfacts") {
            if (tag.ref !== undefined) keys.add(detailKey(tag.s, tag.ref));
        }
    }
    return keys;
}

/** A row's source_detail after its amounts are scaled by `factor` (servings, or
 * the grams of an item whose amount changed). Scaling a row's values by the same
 * factor scales the amount each record-backed value was matched for, so the tag
 * still describes the stored values; the record and the name stay. Factor 1
 * returns the detail unchanged. */
export function scaleSourceDetail(
    detail: SourceDetail | null,
    factor: number,
): SourceDetail | null {
    if (!detail || factor === 1) return detail;
    const out: SourceDetail = {};
    for (const [k, entry] of Object.entries(detail)) {
        const scaled: SourceDetailEntry = { ...entry };
        if (entry.amount_g !== undefined)
            scaled.amount_g = round4(entry.amount_g * factor);
        if (entry.servings !== undefined)
            scaled.servings = round4(entry.servings * factor);
        out[k] = scaled;
    }
    return out;
}

const round4 = (v: number): number => Math.round(v * 10000) / 10000;

/** A detail map cut to the entries its tags reference, or null when none. */
function pruneDetail(
    detail: SourceDetail | null,
    sources: NutrientSources,
): SourceDetail | null {
    if (!detail) return null;
    const keep = referencedDetailKeys(sources);
    const out: SourceDetail = {};
    for (const key of keep) {
        if (detail[key]) out[key] = detail[key];
    }
    return Object.keys(out).length > 0 ? out : null;
}

/** True when an unchanged record tag's stored amount is replaced by the fresh
 * detail's amount for the same record. */
function amountReplaced(
    tag: NutrientTag,
    oldDetail: SourceDetail,
    freshDetail: SourceDetail,
): boolean {
    if (tag.s === "mixed" || tag.s === "user" || tag.s === "estimate")
        return false;
    if (tag.ref === undefined) return false;
    const k = detailKey(tag.s, tag.ref);
    const fresh = freshDetail[k];
    if (!fresh) return false;
    const old = oldDetail[k];
    return (
        !old ||
        old.amount_g !== fresh.amount_g ||
        old.servings !== fresh.servings
    );
}

/** The tag of an unchanged nutrient: its stored one, or estimate when the
 * record's amount no longer describes it. */
function keptTag(
    stored: NutrientTag | undefined,
    oldDetail: SourceDetail,
    freshDetail: SourceDetail,
): NutrientTag | undefined {
    if (!stored) return undefined;
    return amountReplaced(stored, oldDetail, freshDetail)
        ? { s: "estimate" }
        : stored;
}

/** The tag of a changed or restated nutrient, undefined when it loses its
 * label. A restated key the caller named user_stated is "user" even if the
 * resolver returned no tag for it: its stored label never survives a
 * restatement by accident. */
function freshTag(
    resolved: NutrientTag | undefined,
    restated: boolean,
): NutrientTag | undefined {
    if (resolved) return resolved;
    return restated ? { s: "user" } : undefined;
}

/**
 * The per-nutrient merge an update_meal on a plain meal applies. A nutrient whose
 * value changed takes the fresh tag `changed` provides for it (from
 * resolveNutrientSources over the changed keys) or loses its label when none is
 * given. An unchanged nutrient keeps its stored tag, so a legacy row's untagged
 * nutrient stays untagged, with one exception: a nutrient in `restated` (the
 * caller sent its value again and named it user_stated) takes the fresh tag
 * whether or not the value moved, so re-stating a figure labels it as the
 * user's own. A nutrient the call does not send is never in `restated`, so its
 * stored tag is kept whatever user_stated says. A nutrient now null has no entry.
 *
 * source_detail is per record but the amount is per use: one record id carries
 * one amount. So when the fresh detail sets a record to a different amount than
 * an unchanged tag was checked against, that unchanged tag becomes estimate
 * rather than naming an amount it was never matched for.
 */
export function mergeProvenance(input: {
    oldValues: LoggedValues;
    newValues: LoggedValues;
    oldSources: NutrientSources | null;
    oldDetail: SourceDetail | null;
    changed: { sources: NutrientSources; detail: SourceDetail | null };
    /** Nutrients the caller sent with a value and named user_stated. */
    restated?: readonly MealNutrientKey[];
}): { sources: NutrientSources; detail: SourceDetail | null } {
    const restated = new Set<MealNutrientKey>(input.restated ?? []);
    const oldDetail = input.oldDetail ?? {};
    const freshDetail = input.changed.detail ?? {};
    const sources: NutrientSources = {};
    for (const key of PROVENANCE_NUTRIENT_KEYS) {
        if (input.newValues[key] == null) continue;
        const changed = (input.oldValues[key] ?? null) !== input.newValues[key];
        const tag =
            changed || restated.has(key)
                ? freshTag(input.changed.sources[key], restated.has(key))
                : keptTag(input.oldSources?.[key], oldDetail, freshDetail);
        if (tag) sources[key] = tag;
    }
    const detail = pruneDetail({ ...oldDetail, ...freshDetail }, sources);
    return { sources, detail };
}

/** Whole-percent shares of the weights that sum to exactly 100 (largest
 * remainder), zero shares dropped, largest first. */
function wholeShares(
    weights: Map<NutrientSource, number>,
): { s: NutrientSource; share: number }[] {
    const total = [...weights.values()].reduce((a, b) => a + b, 0);
    const exact = [...weights.entries()].map(([s, w]) => ({
        s,
        raw: total === 0 ? 0 : (w / total) * 100,
    }));
    const floors = exact.map((e) => ({ ...e, share: Math.floor(e.raw) }));
    let left = 100 - floors.reduce((a, e) => a + e.share, 0);
    const byRemainder = [...floors].sort(
        (a, b) => b.raw - Math.floor(b.raw) - (a.raw - Math.floor(a.raw)),
    );
    for (const e of byRemainder) {
        if (left <= 0) break;
        e.share += 1;
        left -= 1;
    }
    return floors
        .filter((e) => e.share > 0)
        .sort((a, b) => b.share - a.share)
        .map(({ s, share }) => ({ s, share }));
}

/** One item's part in its meal's labels: what it carries and how each value
 * is labelled. */
interface ItemProvenance {
    values: LoggedValues;
    sources: NutrientSources | null;
    detail?: SourceDetail | null;
}

/** The label of one nutrient's meal total, from the items that carry it (at
 * least one). Null when an item's share of the total cannot be named. */
function derivedTag(
    key: MealNutrientKey,
    carriers: ItemProvenance[],
): NutrientTag | null {
    const tags = carriers.map((i) => i.sources?.[key]);
    if (tags.some((t) => t === undefined || t.s === "mixed")) return null;
    const plain = tags as SourceTag[];
    const first = plain[0]!;
    const sameSource = plain.every((t) => t.s === first.s);
    if (sameSource) {
        // One source. The record is named only when every carrier names
        // the same one; two USDA foods still make a single USDA label.
        const sharedRef = plain.every((t) => t.ref === first.ref)
            ? first.ref
            : undefined;
        return sharedRef !== undefined
            ? { s: first.s, ref: sharedRef }
            : { s: first.s };
    }
    const weights = new Map<NutrientSource, number>();
    carriers.forEach((c, idx) => {
        const w = Math.abs(c.values[key] as number);
        const s = plain[idx]!.s;
        weights.set(s, (weights.get(s) ?? 0) + w);
    });
    const totalWeight = [...weights.values()].reduce((a, b) => a + b, 0);
    if (totalWeight === 0) {
        // Every carrier is zero: count them equally.
        weights.clear();
        plain.forEach((t) => weights.set(t.s, (weights.get(t.s) ?? 0) + 1));
    }
    return { s: "mixed", parts: wholeShares(weights) };
}

/** How many items name each record, by detail key. */
function countRecordUses(items: ItemProvenance[]): Map<string, number> {
    const referencing = new Map<string, number>();
    for (const item of items) {
        const keys = new Set<string>();
        for (const tag of Object.values(item.sources ?? {})) {
            if (tag && tag.s !== "mixed" && tag.ref !== undefined)
                keys.add(detailKey(tag.s as RecordSource, tag.ref));
        }
        for (const k of keys) referencing.set(k, (referencing.get(k) ?? 0) + 1);
    }
    return referencing;
}

/**
 * Meal-level labels derived from its items. For each nutrient that any item
 * carries, the items that carry it (values null are skipped) are weighted by
 * their value. A single source and reference across them is that label;
 * otherwise the label is "mixed" with whole-percent parts. A carrying item with
 * no label for the nutrient leaves the meal's total unlabelled, since its
 * share of the total cannot be named.
 */
export function deriveMealProvenance(items: ItemProvenance[]): {
    sources: NutrientSources;
    detail: SourceDetail | null;
} {
    const sources: NutrientSources = {};
    for (const key of PROVENANCE_NUTRIENT_KEYS) {
        const carriers = items.filter((i) => i.values[key] != null);
        if (carriers.length === 0) continue;
        const tag = derivedTag(key, carriers);
        if (tag) sources[key] = tag;
    }
    // A record's amount belongs to one item's values. When several items name
    // the same record, the meal's total is the sum over them, which no single
    // amount describes, so the amount is dropped; the record still names it.
    const referencing = countRecordUses(items);
    const merged: SourceDetail = {};
    for (const item of items) {
        for (const [k, entry] of Object.entries(item.detail ?? {})) {
            if (merged[k]) continue;
            merged[k] =
                (referencing.get(k) ?? 0) > 1 ? withoutAmount(entry) : entry;
        }
    }
    return { sources, detail: pruneDetail(merged, sources) };
}

/** One tag with "user" turned into "estimate", in a mixed tag's parts too (their
 * shares then join any estimate part). */
function userTagAsEstimate(tag: NutrientTag): NutrientTag {
    if (tag.s === "user") return { s: "estimate" };
    if (tag.s !== "mixed") return tag;
    const shares = new Map<NutrientSource, number>();
    for (const p of tag.parts) {
        const s = p.s === "user" ? "estimate" : p.s;
        shares.set(s, (shares.get(s) ?? 0) + p.share);
    }
    const parts = [...shares].map(([s, share]) => ({ s, share }));
    return parts.length === 1 && parts[0]!.s === "estimate"
        ? { s: "estimate" }
        : { s: "mixed", parts };
}

/** The labels for a copy that goes to another person: "user" there would say
 * that person gave the figure, so it becomes "estimate", inside mixed tags too.
 * Record-backed labels stay. */
export function userLabelsAsEstimates(
    sources: NutrientSources | null | undefined,
): NutrientSources | null | undefined {
    if (!sources) return sources;
    const out: NutrientSources = {};
    for (const key of PROVENANCE_NUTRIENT_KEYS) {
        const tag = sources[key];
        if (!tag) continue;
        out[key] = userTagAsEstimate(tag);
    }
    return out;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === "object" && !Array.isArray(v);

/** A detail entry with its amount removed: the record and its metadata stay. */
function withoutAmount(entry: SourceDetailEntry): SourceDetailEntry {
    const { amount_g: _grams, servings: _servings, ...rest } = entry;
    return rest;
}

/** Shape-checks one part of a stored mixed tag, or null. */
function parseMixedPart(
    raw: unknown,
): { s: NutrientSource; share: number } | null {
    if (!isObject(raw)) return null;
    if (!NUTRIENT_SOURCES.includes(raw.s as NutrientSource)) return null;
    const share = raw.share;
    if (
        typeof share !== "number" ||
        !Number.isInteger(share) ||
        share < 1 ||
        share > 100
    )
        return null;
    return { s: raw.s as NutrientSource, share };
}

/** A stored mixed tag from its parts, or null unless every part parses and the
 * shares sum to 100. */
function parseMixedTag(raw: unknown): MixedTag | null {
    if (!Array.isArray(raw) || raw.length < 1) return null;
    const parts: { s: NutrientSource; share: number }[] = [];
    for (const p of raw) {
        const part = parseMixedPart(p);
        if (!part) return null;
        parts.push(part);
    }
    const total = parts.reduce((a, p) => a + p.share, 0);
    return total === 100 ? { s: "mixed", parts } : null;
}

/** Shape-checks one stored tag, or null. */
function parseTag(raw: unknown): NutrientTag | null {
    if (!isObject(raw)) return null;
    if (raw.s === "mixed") return parseMixedTag(raw.parts);
    if (!NUTRIENT_SOURCES.includes(raw.s as NutrientSource)) return null;
    const s = raw.s as NutrientSource;
    if (s === "usda" || s === "openfoodfacts") {
        // A record-backed tag may name no record when the item records it
        // came from differ (deriveMealProvenance); its ref is then absent.
        if (raw.ref === undefined) return { s };
        if (typeof raw.ref !== "string" || !/^\d{1,14}$/.test(raw.ref))
            return null;
        return { s, ref: raw.ref };
    }
    if (raw.ref !== undefined) return null;
    return { s };
}

/** A stored nutrient_sources value, shape-checked. Entries that do not parse,
 * or name a nutrient the map does not know, are dropped (an unknown label
 * stays unknown). Null when the value is not an object or nothing survives. */
export function parseNutrientSources(raw: unknown): NutrientSources | null {
    if (!isObject(raw)) return null;
    const out: NutrientSources = {};
    for (const key of PROVENANCE_NUTRIENT_KEYS) {
        if (!(key in raw)) continue;
        const tag = parseTag(raw[key]);
        if (tag) out[key] = tag;
    }
    return Object.keys(out).length > 0 ? out : null;
}

/** Shape-checks one stored detail entry, or null when it has no name. Other
 * fields that do not parse are left out. */
function parseDetailEntry(value: unknown): SourceDetailEntry | null {
    if (!isObject(value)) return null;
    if (typeof value.name !== "string" || value.name.length === 0) return null;
    const entry: SourceDetailEntry = {
        name: value.name.slice(0, MAX_SOURCE_NAME_CHARS),
    };
    if (typeof value.data_type === "string" && value.data_type.length <= 40)
        entry.data_type = value.data_type;
    if (isPositive(value.amount_g)) entry.amount_g = value.amount_g;
    if (isPositive(value.servings)) entry.servings = value.servings;
    if (typeof value.fetched_at === "string" && value.fetched_at.length <= 40)
        entry.fetched_at = value.fetched_at;
    return entry;
}

/** A stored source_detail value, shape-checked. Keys must be "usda:<digits>" or
 * "openfoodfacts:<digits>"; bad entries are dropped. Null when nothing
 * survives. */
export function parseSourceDetail(raw: unknown): SourceDetail | null {
    if (!isObject(raw)) return null;
    const out: SourceDetail = {};
    for (const [key, value] of Object.entries(raw)) {
        if (!/^(usda|openfoodfacts):\d{1,14}$/.test(key)) continue;
        const entry = parseDetailEntry(value);
        if (entry) out[key] = entry;
    }
    return Object.keys(out).length > 0 ? out : null;
}

const isPositive = (v: unknown): v is number =>
    typeof v === "number" && Number.isFinite(v) && v > 0;

/** The widget-facing form of one tag, as it appears in _meta. Names come from
 * the row's detail and are cut to META_NAME_CHARS (an ellipsis marks the cut);
 * amounts are never sent. */
export interface SourceMeta {
    s: NutrientSource | "mixed";
    ref?: string;
    name?: string;
    data_type?: string;
    parts?: { s: NutrientSource; share: number }[];
}

/** One row's labels for the widget, keyed by nutrient. */
export type SourcesMeta = Partial<Record<MealNutrientKey, SourceMeta>>;

/** The widget payload under NUTRIENT_SOURCES_META_KEY (src/widgets.ts): `meals`
 * is aligned by position with structuredContent.meals; each slot holds that
 * meal's labels and its items' labels in stored position order (items aligned
 * with the meal-items payload). */
export interface NutrientSourcesMeta {
    v: 1;
    meals: ({
        meal: SourcesMeta | null;
        items: (SourcesMeta | null)[] | null;
    } | null)[];
}

/** The widget-facing form of one tag, named from the row's detail. */
function tagMeta(tag: NutrientTag, detail: SourceDetail | null): SourceMeta {
    if (tag.s === "mixed") return { s: "mixed", parts: tag.parts };
    const meta: SourceMeta = { s: tag.s };
    if (tag.ref === undefined) return meta;
    meta.ref = tag.ref;
    const entry = detail?.[detailKey(tag.s as RecordSource, tag.ref)];
    if (!entry) return meta;
    meta.name =
        entry.name.length > META_NAME_CHARS
            ? `${entry.name.slice(0, META_NAME_CHARS - 1)}…`
            : entry.name;
    if (entry.data_type !== undefined) meta.data_type = entry.data_type;
    return meta;
}

/** Labels for the widget from one row's sources and detail. The alcohol gate
 * applies exactly as it does to the meal-items payload: with tracking off,
 * alcohol_g carries no label. Null when nothing is left to send. */
export function metaFor(
    sources: NutrientSources | null,
    detail: SourceDetail | null,
    alcoholOn: boolean,
): SourcesMeta | null {
    if (!sources) return null;
    const out: SourcesMeta = {};
    for (const key of PROVENANCE_NUTRIENT_KEYS) {
        const tag = sources[key];
        if (!tag) continue;
        if (key === "alcohol_g" && !alcoholOn) continue;
        out[key] = tagMeta(tag, detail);
    }
    return Object.keys(out).length > 0 ? out : null;
}

/**
 * The _meta payload for a tool result. `rowMeals` are the meals behind the
 * tool's breakdown rows, in row order (the same list buildMealItemsMeta takes).
 * `mealSources` maps each meal id to its own labels and detail; `items` maps a
 * meal id to its items, in position order, each carrying its own labels. Returns
 * null when nothing has a label, so the caller omits the key.
 */
export function buildNutrientSourcesMeta(
    rowMeals: readonly { id: string }[],
    mealSources: ReadonlyMap<
        string,
        { sources: NutrientSources | null; detail: SourceDetail | null }
    >,
    items: ReadonlyMap<
        string,
        readonly {
            nutrient_sources?: NutrientSources | null;
            source_detail?: SourceDetail | null;
        }[]
    >,
    alcoholOn: boolean,
): NutrientSourcesMeta | null {
    let any = false;
    const meals = rowMeals.map((row) => {
        const own = mealSources.get(row.id);
        const meal = metaFor(
            own?.sources ?? null,
            own?.detail ?? null,
            alcoholOn,
        );
        const itemList = items.get(row.id);
        const itemMetas = itemList?.length
            ? itemList.map((i) =>
                  metaFor(
                      i.nutrient_sources ?? null,
                      i.source_detail ?? null,
                      alcoholOn,
                  ),
              )
            : null;
        const itemsAny = itemMetas?.some((m) => m !== null) ?? false;
        if (!meal && !itemsAny) return null;
        any = true;
        return { meal, items: itemMetas };
    });
    return any ? { v: 1, meals } : null;
}

const SOURCE_WORDS: Record<NutrientSource, string> = {
    usda: "USDA FoodData Central",
    openfoodfacts: "Open Food Facts",
    user: "your figures",
    estimate: "estimated",
};

const NUTRIENT_WORDS: Record<MealNutrientKey, string> = {
    calories: "calories",
    protein_g: "protein",
    carbs_g: "carbs",
    fat_g: "fat",
    saturated_fat_g: "saturated fat",
    trans_fat_g: "trans fat",
    fiber_g: "fiber",
    sugar_g: "sugar",
    added_sugar_g: "added sugar",
    alcohol_g: "alcohol",
    caffeine_mg: "caffeine",
    sodium_mg: "sodium",
};

/** Tags that share this id are named together, in one clause. */
function tagGroupId(tag: NutrientTag): string {
    if (tag.s === "mixed")
        return `mixed:${tag.parts.map((p) => p.s + p.share).join("")}`;
    if (tag.s === "estimate" || tag.s === "user") return tag.s;
    return `${tag.s}:${tag.ref ?? ""}`;
}

/** A mixed tag's parts as text: "<source> 60%, <source> 40%". */
function mixedShares(
    tag: MixedTag,
    words: Record<NutrientSource, string>,
): string {
    return tag.parts.map((p) => `${words[p.s]} ${p.share}%`).join(", ");
}

/** A record's id as it follows the source's name, or "" when the tag names no
 * record. */
function recordIdSuffix(source: RecordSource, ref: string | undefined): string {
    return ref ? ` ${source === "usda" ? "" : "barcode "}${ref}` : "";
}

/** The amount a record's values were matched for ("150 g", "2 servings"), or
 * null when the detail does not say. */
function matchedAmount(
    source: RecordSource,
    ref: string | undefined,
    detail: SourceDetail | null,
): string | null {
    const entry = ref ? detail?.[detailKey(source, ref)] : undefined;
    if (entry?.amount_g !== undefined) return `${entry.amount_g} g`;
    if (entry?.servings !== undefined)
        return `${entry.servings} ${entry.servings === 1 ? "serving" : "servings"}`;
    return null;
}

/** What the sources line says of the nutrients under one tag. */
function sourcesLineLabel(
    tag: NutrientTag,
    detail: SourceDetail | null,
): string {
    if (tag.s === "mixed") return `a mix (${mixedShares(tag, SOURCE_WORDS)})`;
    if (tag.s === "estimate") return "estimated";
    if (tag.s === "user") return "from your figures";
    const amount = matchedAmount(tag.s, tag.ref, detail);
    return `match ${SOURCE_WORDS[tag.s]}${recordIdSuffix(tag.s, tag.ref)}${amount === null ? "" : ` for ${amount}`}`;
}

/**
 * The one model-facing line for a write's provenance (`content` only), or null
 * when there is nothing to say. Wording says a value matches the record for the
 * amount given. It does not say the value is verified: the model supplies the
 * grams. An all-estimate row says so only when the caller sent a food_ref (the
 * caller tells us with `refSent`), since without one "estimated" is the default
 * and the line would be noise.
 *
 * Example: "Sources: calories, protein, carbs, fat match USDA FoodData Central
 * 171477 for 150 g; fiber, sugar estimated."
 */
export function formatSourcesLine(
    sources: NutrientSources | null,
    detail: SourceDetail | null,
    opts: { refSent: boolean },
): string | null {
    if (!sources) return null;
    const groups = new Map<string, { label: string; keys: string[] }>();
    for (const key of PROVENANCE_NUTRIENT_KEYS) {
        const tag = sources[key];
        if (!tag) continue;
        pushGroup(
            groups,
            tagGroupId(tag),
            sourcesLineLabel(tag, detail),
            NUTRIENT_WORDS[key],
        );
    }
    if (groups.size === 0) return null;
    const onlyEstimates = groups.size === 1 && groups.has("estimate");
    if (onlyEstimates && !opts.refSent) return null;
    if (onlyEstimates) return "Sources: all values estimated.";
    const parts = [...groups.values()].map(
        (g) => `${g.keys.join(", ")} ${g.label}`,
    );
    return `Sources: ${parts.join("; ")}.`;
}

function pushGroup(
    groups: Map<string, { label: string; keys: string[] }>,
    id: string,
    label: string,
    word: string,
): void {
    const group = groups.get(id) ?? { label, keys: [] };
    group.keys.push(word);
    groups.set(id, group);
}

/** One ingredient as the item block names it: the user's own text for the name,
 * and the labels the item was written with. */
export interface ItemSourcesInput {
    name: string;
    nutrient_sources?: NutrientSources | null;
    source_detail?: SourceDetail | null;
}

/** Longest ingredient name echoed in the model text. */
const ITEM_NAME_TEXT_CHARS = 80;

/** Whether a row carries a record-backed or user-stated label, the only kinds
 * an ingredient line names. Estimates alone do not earn a line. */
function namesALabel(sources: NutrientSources): boolean {
    return Object.values(sources).some(
        (tag) =>
            tag !== undefined &&
            (tag.s === "usda" ||
                tag.s === "openfoodfacts" ||
                tag.s === "user" ||
                (tag.s === "mixed" &&
                    tag.parts.some(
                        (p) =>
                            p.s === "usda" ||
                            p.s === "openfoodfacts" ||
                            p.s === "user",
                    ))),
    );
}

/** How an ingredient line words one tag, given the nutrients it covers. */
function compactClause(
    tag: NutrientTag,
    detail: SourceDetail | null,
): (keys: string) => string {
    if (tag.s === "mixed") {
        const shares = mixedShares(tag, COMPACT_SOURCE);
        return (keys) => `${keys} mixed: ${shares}`;
    }
    if (tag.s === "estimate") return (keys) => `${keys} estimated`;
    if (tag.s === "user") return (keys) => `your figures for ${keys}`;
    const amount = matchedAmount(tag.s, tag.ref, detail);
    const record = `${COMPACT_SOURCE[tag.s]}${recordIdSuffix(tag.s, tag.ref)}${amount === null ? "" : ` (${amount})`}`;
    return (keys) => `${record} for ${keys}`;
}

/** The compact clauses of one row's labels, grouped by label, for an ingredient
 * line: "USDA 171477 (150 g) for calories, protein; fiber estimated". Null when
 * the row has no label to name. */
function compactLabelClauses(
    sources: NutrientSources,
    detail: SourceDetail | null,
): string | null {
    const groups = new Map<
        string,
        { render: (keys: string) => string; keys: string[] }
    >();
    for (const key of PROVENANCE_NUTRIENT_KEYS) {
        const tag = sources[key];
        if (!tag) continue;
        const id = tagGroupId(tag);
        const group = groups.get(id) ?? {
            render: compactClause(tag, detail),
            keys: [],
        };
        group.keys.push(NUTRIENT_WORDS[key]);
        groups.set(id, group);
    }
    if (groups.size === 0) return null;
    return [...groups.values()]
        .map((g) => g.render(g.keys.join(", ")))
        .join("; ");
}

const COMPACT_SOURCE: Record<NutrientSource, string> = {
    usda: "USDA",
    openfoodfacts: "Open Food Facts",
    user: "your figures",
    estimate: "estimated",
};

/**
 * The model-facing ingredient lines for an itemized write (`content` only): one
 * line per item that carries a record-backed or user-stated label, under an
 * "Ingredient sources:" heading. Null when no item qualifies, so the caller adds
 * nothing. The item name is the caller's own text, so it is only echoed here and
 * never logged (the runtime log carries the analytics line alone).
 *
 * Example: "- chicken breast: USDA 171477 (150 g) for calories, protein, carbs,
 * fat; fiber, sugar estimated"
 */
export function formatItemSourcesBlock(
    items: readonly ItemSourcesInput[],
): string | null {
    const lines: string[] = [];
    for (const item of items) {
        const sources = item.nutrient_sources ?? null;
        if (!sources || !namesALabel(sources)) continue;
        const clauses = compactLabelClauses(
            sources,
            item.source_detail ?? null,
        );
        if (!clauses) continue;
        const name = item.name.replace(/\s+/g, " ").trim();
        const shown =
            name.length > ITEM_NAME_TEXT_CHARS
                ? `${name.slice(0, ITEM_NAME_TEXT_CHARS - 1)}…`
                : name;
        lines.push(`- ${shown}: ${clauses}`);
    }
    return lines.length > 0
        ? ["Ingredient sources:", ...lines].join("\n")
        : null;
}

// ---------- Export and import ----------

/** The provenance_version value every row of this server's own export carries.
 * A file whose rows say so wrote its nutrient_sources and source_detail cells
 * itself. Any other file (a foreign app, a hand-made sheet) has no marker, so
 * its provenance is never read. */
export const PROVENANCE_EXPORT_VERSION = "1";

/** True when a row's provenance_version marks it as this server's own export.
 * Accepts the string the CSV carries and the number a JSON caller may send. */
export function isOwnProvenanceExport(version: unknown): boolean {
    return version === PROVENANCE_EXPORT_VERSION || version === 1;
}

/** A JSON cell from an import row: parsed when it is text, passed through when
 * it is already a value, undefined when the text is not JSON. */
export function parseJsonCell(raw: unknown): unknown {
    if (typeof raw !== "string") return raw;
    try {
        return JSON.parse(raw);
    } catch {
        return undefined;
    }
}

/** An import row's provenance, shape-checked but NOT yet verified (see
 * reverifyImported). Null when the row is not from our own export, or its
 * nutrient_sources does not parse to anything. */
export function importedProvenance(row: {
    provenance_version?: unknown;
    nutrient_sources?: unknown;
    source_detail?: unknown;
}): { sources: NutrientSources; detail: SourceDetail | null } | null {
    if (!isOwnProvenanceExport(row.provenance_version)) return null;
    const sources = parseNutrientSources(parseJsonCell(row.nutrient_sources));
    if (!sources) return null;
    return {
        sources,
        detail: parseSourceDetail(parseJsonCell(row.source_detail)),
    };
}

/** Looks up the cached record for one source and id, ignoring TTL, or null. */
export type RecordLookup = (
    source: RecordSource,
    id: string,
) => Promise<ReferenceRecord | null>;

/**
 * Wraps a RecordLookup so each distinct (source, id) is read at most once for
 * as long as the wrapper lives. A whole import shares one wrapper, so N rows
 * that name the same record cost one lookup rather than N. A failed lookup is
 * remembered as a miss too, the same as reverifyImported treats it.
 */
export function memoizeRecordLookup(lookup: RecordLookup): RecordLookup {
    const found = new Map<string, Promise<ReferenceRecord | null>>();
    return (source, id) => {
        const k = detailKey(source, id);
        let hit = found.get(k);
        if (!hit) {
            // The async wrapper turns a synchronous throw from `lookup` into a
            // rejection, so it is remembered as a miss like any other failure.
            hit = (async () => lookup(source, id))().catch(() => null);
            found.set(k, hit);
        }
        return hit;
    };
}

export interface ReverifyResult {
    sources: NutrientSources | null;
    detail: SourceDetail | null;
    /** Record-backed tags that did not re-verify and became estimate. */
    downgraded: number;
}

/** A detail entry for a re-verified record: the record's name and type, with
 * the file's amount and fetch time. */
function refreshedEntry(
    entry: SourceDetailEntry,
    record: ReferenceRecord,
): SourceDetailEntry {
    const out: SourceDetailEntry = {
        name: record.name.slice(0, MAX_SOURCE_NAME_CHARS),
    };
    if (record.data_type !== null) out.data_type = record.data_type;
    if (entry.amount_g !== undefined) out.amount_g = entry.amount_g;
    if (entry.servings !== undefined) out.servings = entry.servings;
    if (entry.fetched_at !== undefined) out.fetched_at = entry.fetched_at;
    return out;
}

/** Whether an imported tag names no record to re-check: a user or estimate tag,
 * or a mixed one with no record-backed part. */
function keptWithoutRecheck(tag: NutrientTag): boolean {
    if (tag.s === "mixed")
        return !tag.parts.some(
            (p) => p.s === "usda" || p.s === "openfoodfacts",
        );
    return tag.s === "user" || tag.s === "estimate";
}

/** The cached record an imported record-backed tag still matches for `key`,
 * with the file's detail entry for it. Null when the tag or the detail names
 * no record, the lookup misses, or the value does not match. */
async function rematchRecord(
    tag: SourceTag,
    key: MealNutrientKey,
    row: { detail: SourceDetail | null; values: LoggedValues },
    lookup: RecordLookup,
): Promise<{
    source: RecordSource;
    id: string;
    entry: SourceDetailEntry;
    record: ReferenceRecord;
} | null> {
    const source = tag.s as RecordSource;
    const id = tag.ref;
    if (id === undefined) return null;
    const entry = row.detail?.[detailKey(source, id)];
    if (!entry) return null;
    try {
        const ref = parseFoodRef({
            source,
            id,
            amount_g: entry.amount_g,
            servings: entry.servings,
        });
        const record = await lookup(source, id);
        if (record === null) return null;
        return verifiedKeys(ref, record, row.values).has(key)
            ? { source, id, entry, record }
            : null;
    } catch {
        return null;
    }
}

/**
 * Re-checks an imported file's record-backed tags. A usda or openfoodfacts tag
 * keeps its source only when the record is still cached and the imported value
 * matches it for the amount source_detail names; every other one becomes
 * estimate. user and estimate tags are kept as they are. A meal-level mixed tag
 * names no record, so it cannot be re-checked: it stays only when no part is
 * record-backed. Values that are null in the row lose their tag. Never throws:
 * a failed lookup is a miss.
 */
export async function reverifyImported(input: {
    sources: NutrientSources;
    detail: SourceDetail | null;
    values: LoggedValues;
    lookup: RecordLookup;
}): Promise<ReverifyResult> {
    const out: NutrientSources = {};
    // The detail of each record that re-verified, rebuilt from the cached
    // record so its name is the record's, not the file's (which may carry an
    // export's formula-defusing apostrophe). The amount and fetch time are the
    // file's: they describe the use, not the record.
    const refreshed = new Map<string, SourceDetailEntry>();
    let downgraded = 0;
    const lookups = new Map<string, Promise<ReferenceRecord | null>>();
    const lookupOnce = (source: RecordSource, id: string) => {
        const k = detailKey(source, id);
        let found = lookups.get(k);
        if (!found) {
            found = input.lookup(source, id).catch(() => null);
            lookups.set(k, found);
        }
        return found;
    };

    for (const key of PROVENANCE_NUTRIENT_KEYS) {
        const tag = input.sources[key];
        if (!tag || input.values[key] == null) continue;
        if (keptWithoutRecheck(tag)) {
            out[key] = tag;
            continue;
        }
        const match =
            tag.s === "mixed"
                ? null
                : await rematchRecord(tag, key, input, lookupOnce);
        if (match) {
            const { source, id, entry, record } = match;
            out[key] = { s: source, ref: id };
            refreshed.set(detailKey(source, id), refreshedEntry(entry, record));
        } else {
            out[key] = { s: "estimate" };
            downgraded++;
        }
    }

    const detail: SourceDetail = Object.fromEntries(refreshed);
    return {
        sources: Object.keys(out).length > 0 ? out : null,
        detail: Object.keys(detail).length > 0 ? detail : null,
        downgraded,
    };
}
