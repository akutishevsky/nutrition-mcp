// Bulk meal import: row validation, timestamp resolution, per-row idempotency
// keys, batch integrity checks, and the insert orchestration.
//
// All of this is deliberately free of Supabase access so it can be unit-tested
// with plain fixtures (the export.ts / search.ts convention) — getSupabase()
// has no injection seam. src/mcp.ts is a thin adapter that supplies `insert`
// and `existingKeys`.
//
// Two non-obvious invariants live here:
//
//   1. Every row carries an EXPLICIT idempotency key ending in an occurrence
//      ordinal. insertMeal derives a content hash when no key is given, and
//      that hash includes logged_at — but a date-only import anchors every row
//      on a day to the same instant, so two genuinely separate identical rows
//      would hash alike and the second would be silently swallowed as
//      "deduplicated". The ordinal distinguishes them while keeping a re-run of
//      the same file a perfect no-op (same multiset -> same ordinals).
//
//   2. A resolved timestamp must read back as the calendar date it came from.
//      dateInTz decides which day a meal belongs to on every read path, so
//      resolveLoggedAt asserts the round trip rather than trusting the math.

import { z } from "zod";
import type { MealInput, MealInsertResult } from "./supabase.js";
import {
    BASE_MEAL_TYPES,
    MEAL_TYPES,
    isBaseMealType,
    type BaseMealType,
    type MealType,
} from "./meal-types.js";
import {
    LOGGED_AT_FIX,
    loggedAtFailureReason,
    parseLoggedAt,
    validateTz,
} from "./tz.js";
import { decodeEscapeSequences } from "./normalize.js";
import { toStoredInteger } from "./units.js";
import { addedSugarError } from "./added-sugar.js";
import {
    detailKey,
    importedProvenance,
    memoizeRecordLookup,
    reverifyImported,
    type NutrientSources,
    type RecordLookup,
    type RecordSource,
    type SourceDetail,
} from "./provenance.js";
import type { MealNutrientKey } from "./meal-items.js";

export type { MealType };

/** Max rows per call. Enforced here, not in Zod: a schema-level violation is
 *  rejected before the handler runs, which loses the whole structured report. */
export const MAX_ROWS_PER_CALL = 50;

export const MAX_CALORIES = 20_000;
export const MAX_MACRO_G = 5_000;
/** Alcohol gets a far tighter ceiling than the other macros. 5,000 g would be
 *  ~357 US standard drinks (14 g each, NIAAA), which passes any mis-mapped
 *  column without complaint; 500 g is ~36 drinks, still comfortably above the
 *  largest real single row we can construct — a full 700 mL bottle of 40% ABV
 *  spirits is 221 g, and a whole aggregated heavy-drinking day is under 350 g —
 *  while rejecting the likely mistake of pointing the column at millilitres of
 *  drink (a 750 mL bottle of wine) or at a stray extra digit. */
export const MAX_ALCOHOL_G = 500;
/** Milligrams, not grams — the only nutrient bound here that is not in grams.
 *  5,000 mg is ~50 espressos or ~12 g of pure caffeine, well past the lethal
 *  range and far above any single row a real export can produce, while still
 *  catching the mistake that matters: a column pointed at grams of coffee
 *  BEANS, or a stray digit. A grams-valued caffeine column is the opposite
 *  failure — 0.18 instead of 180 — and no ceiling can catch that, which is why
 *  the header must carry the unit (see CSV_COLUMNS in src/export.ts). */
export const MAX_CAFFEINE_MG = 5_000;
/** Milligrams, like caffeine. 20,000 mg (20 g of sodium, about 50 g of salt) is
 *  far above any single real meal — a very salty restaurant meal or a bowl of
 *  ramen with its broth is a few thousand mg — while catching the mistakes that
 *  matter: a column holding grams of SALT read as mg of sodium is small, but a
 *  sodium column in micrograms or a stray extra digit lands above it. Like
 *  every other ceiling here it is a typo guard, not a health band. */
export const MAX_SODIUM_MG = 20_000;
const MAX_DESCRIPTION_CHARS = 2_000;
const MAX_NOTES_CHARS = 4_000;
const MAX_PAST_MS = 20 * 365.25 * 24 * 3600 * 1000;
const MAX_FUTURE_MS = 48 * 3600 * 1000;
/** Rounding slack when reconciling the caller's kcal control total. */
const KCAL_TOLERANCE_FRACTION = 0.005;

/** Spellings that do not reduce to a canonical type by case, separators or a
 *  plural "s". Keys are the canonical form: lowercase with spaces and hyphens
 *  turned into underscores (see `canonicalMealTypeKey`). */
const MEAL_TYPE_ALIASES = new Map<string, MealType>([
    ["elevenses", "second_breakfast"],
    ["afternoon_tea", "afternoon_snack"],
    ["late_night_snack", "supper"],
    ["preworkout", "pre_workout"],
    ["postworkout", "post_workout"],
]);

/** Values real exports use to mean "no value" (Lose It! writes the string n/a). */
const BLANK_TOKENS = new Set(["", "-", "--", "n/a", "na", "null", "none"]);

const SOURCE_APP_LABELS: Record<string, string> = {
    myfitnesspal: "MyFitnessPal",
    cronometer: "Cronometer",
    loseit: "Lose It!",
    "lose-it": "Lose It!",
    macrofactor: "MacroFactor",
    nutritionix: "Nutritionix",
    fatsecret: "FatSecret",
};

// ---------- Types ----------

export interface ImportRow {
    /** 1-based line in the caller's original file. Used for provenance and to
     *  detect dropped or fabricated rows; never part of the content digest. */
    source_line: number;
    description?: string;
    logged_at?: string;
    /** IANA timezone (e.g. "Europe/Kyiv") this row's `logged_at` should be
     *  read in when it carries no offset. This server's own export writes it
     *  in the `timezone` column so a re-import — restoring a meal deleted
     *  since the export was taken — resolves the wall clock in the zone it
     *  was actually recorded in, not whatever the account's timezone happens
     *  to be now. Blank, absent, or not a recognized IANA identifier falls
     *  back to `deps.tz`; an unrecognized non-blank value is a per-row error
     *  rather than a silent fallback, since a wrong zone the caller thought
     *  they set is worse than an obvious one. */
    timezone?: string;
    meal_type?: string;
    calories?: number;
    protein_g?: number;
    carbs_g?: number;
    fat_g?: number;
    /** Grams of saturated fat, a part of fat_g. Optional and never a gate: a
     *  row without it imports with saturated fat not recorded. */
    saturated_fat_g?: number;
    /** Grams of trans fat. Optional; never part of a goal. */
    trans_fat_g?: number;
    fiber_g?: number;
    /** TOTAL sugars, including sugar naturally present in fruit and milk —
     *  never "added sugar", which has its own field below. */
    sugar_g?: number;
    /** Added sugars only (the US label definition): the part of sugar_g added
     *  during processing or preparation, so never more than it. A row where it
     *  is fails rather than being clamped. */
    added_sugar_g?: number;
    /** Grams of pure ethanol. Stored whatever the caller sends, even when the
     *  profile has alcohol tracking off: that flag gates DISPLAY only, and
     *  dropping a value at the write layer would lose data silently. */
    alcohol_g?: number;
    /** MILLIGRAMS, unlike every gram-valued sibling above — labels, exports and
     *  guidelines all state caffeine in mg, and a shot of espresso is 0.063 g.
     *  The field name carries the unit for the same reason the CSV header does:
     *  a caller reading "caffeine" off a column and sending grams is off by
     *  1000x, and no bound can distinguish that from a genuinely small dose. */
    caffeine_mg?: number;
    /** MILLIGRAMS of sodium (not salt), like caffeine_mg. Optional and never a
     *  gate: a row without it imports with sodium not recorded. */
    sodium_mg?: number;
    notes?: string;
    /** Caller-chosen correlation label. Echoed back; never used as a key. */
    client_row_id?: string;
    /** The meal's id in the file it came from — this server's own CSV export
     *  writes it in the `id` column. Unlike client_row_id this IS a key: a row
     *  that names an existing meal is that meal, not a copy of it, so it is
     *  reported as deduplicated instead of written again. */
    source_id?: string;
    /** The provenance_version marker of this server's own export (src/export.ts).
     *  Only a file that carries it has its nutrient_sources and source_detail
     *  read; a file without it is third-party, and its provenance is ignored. */
    provenance_version?: string | number | null;
    /** The nutrient_sources and source_detail JSON cells of this server's own
     *  export: JSON text from a file, or the parsed object. Shape-checked and
     *  re-verified against the stored food records before they are written. */
    nutrient_sources?: unknown;
    source_detail?: unknown;
}

export interface RowError {
    code: string;
    field?: string;
    message: string;
    suggested_fix?: string;
    /** Whether re-calling with corrected arguments could succeed. */
    retryable: boolean;
}

export interface ResolvedRow {
    input: MealInput;
    /** Normalized `source_id`, or null when the row carried none we can use. */
    source_id: string | null;
    meal_type_inferred: boolean;
    description_synthesized: boolean;
    logged_at_from_bare_date: boolean;
    /** Internal: drives the unset-timezone warning. Not part of the tool's
     *  output schema — the aggregate warning is what a caller acts on. */
    logged_at_used_profile_tz: boolean;
    /** Internal: true when this row supplied its own valid `timezone` and
     *  that — not deps.tz — is what placed logged_at. Scopes the
     *  unset-timezone warning to rows that actually depended on the account
     *  default, so a row carrying its own zone never triggers it. */
    logged_at_used_row_timezone: boolean;
    /** Internal: the meal type and description exactly as the importer
     *  before the meal-type widening would have produced them from the same
     *  source row (`legacyMealType`). The content digest hashes these, not
     *  the stored values, so a file imported earlier keeps its keys and a
     *  replay stays a no-op. Absent on rows built outside `resolveRow`. */
    digest_basis?: { meal_type: BaseMealType; description: string };
    /** The row's own export provenance, shape-checked but not yet verified
     *  against the food records. Null for any row not from our own export. */
    provenance?: {
        sources: NutrientSources;
        detail: SourceDetail | null;
    } | null;
}

export type RowValidation =
    | {
          ok: true;
          index: number;
          source_line: number;
          client_row_id: string | null;
          resolved: ResolvedRow;
      }
    | {
          ok: false;
          index: number;
          source_line: number;
          client_row_id: string | null;
          error: RowError;
      };

type ValidRow = Extract<RowValidation, { ok: true }>;

export type RowStatus =
    | "created"
    | "deduplicated"
    | "failed"
    | "would_create"
    | "would_deduplicate"
    | "not_attempted";

export interface ImportResultRow {
    index: number;
    source_line: number;
    client_row_id: string | null;
    status: RowStatus;
    meal_id: string | null;
    /** Resolved values, echoed so a caller can spot a misparse before trusting
     *  the import — a wrong date column shows up here, not in the totals. */
    description: string | null;
    logged_at: string | null;
    meal_type: string | null;
    meal_type_inferred: boolean;
    description_synthesized: boolean;
    logged_at_from_bare_date: boolean;
    error: RowError | null;
}

export interface ImportSummary {
    total: number;
    created: number;
    deduplicated: number;
    would_create: number;
    failed: number;
    not_attempted: number;
    duplicate_rows_in_file: number;
    rows_without_calories: number;
    /** Echo of the caller's rows_skipped. Rows never sent, so NOT a term in
     *  total = created + deduplicated + failed + not_attempted. */
    skipped_by_caller: number;
}

export interface ImportResult {
    status: "success" | "partial_success" | "failed";
    dry_run: boolean;
    summary: ImportSummary;
    warnings: string[];
    results: ImportResultRow[];
}

// The tool's declared output contract. Lives here beside the types it mirrors
// so serializeImportResult can be tested against it directly — CI runs no
// typecheck, so a drift between the two is only caught by a test.
//
// Failure is a valid value of this schema (status: "failed"), never a separate
// error envelope: the per-row report is the product, and returning isError lets
// hosts surface only the text and drop it.
const IMPORT_ERROR_SCHEMA = z
    .object({
        code: z.string(),
        field: z.string().nullable(),
        message: z.string(),
        suggested_fix: z.string().nullable(),
        retryable: z.boolean(),
    })
    .nullable();

export const BULK_IMPORT_OUTPUT_SCHEMA = z.object({
    status: z.enum(["success", "partial_success", "failed"]),
    dry_run: z.boolean(),
    summary: z.object({
        total: z.number(),
        created: z.number(),
        deduplicated: z.number(),
        would_create: z.number(),
        failed: z.number(),
        not_attempted: z.number(),
        duplicate_rows_in_file: z.number(),
        rows_without_calories: z.number(),
        skipped_by_caller: z.number(),
    }),
    warnings: z.array(z.string()),
    results: z.array(
        z.object({
            index: z.number(),
            source_line: z.number(),
            client_row_id: z.string().nullable(),
            status: z.enum([
                "created",
                "deduplicated",
                "failed",
                "would_create",
                "would_deduplicate",
                "not_attempted",
            ]),
            meal_id: z.string().nullable(),
            description: z.string().nullable(),
            logged_at: z.string().nullable(),
            meal_type: z.string().nullable(),
            meal_type_inferred: z.boolean(),
            description_synthesized: z.boolean(),
            logged_at_from_bare_date: z.boolean(),
            error: IMPORT_ERROR_SCHEMA,
        }),
    ),
});

/**
 * Render an ImportResult as structuredContent.
 *
 * Every `.nullable()` field above is REQUIRED in the emitted JSON Schema —
 * nullable is not optional — so an absent `field`/`suggested_fix` on a RowError
 * has to become an explicit null. Leaving them undefined would drop the key and
 * fail output validation.
 */
export function serializeImportResult(result: ImportResult) {
    return {
        status: result.status,
        dry_run: result.dry_run,
        summary: { ...result.summary },
        warnings: [...result.warnings],
        results: result.results.map((r) => ({
            index: r.index,
            source_line: r.source_line,
            client_row_id: r.client_row_id ?? null,
            status: r.status,
            meal_id: r.meal_id ?? null,
            description: r.description ?? null,
            logged_at: r.logged_at ?? null,
            meal_type: r.meal_type ?? null,
            meal_type_inferred: r.meal_type_inferred,
            description_synthesized: r.description_synthesized,
            logged_at_from_bare_date: r.logged_at_from_bare_date,
            error: r.error
                ? {
                      code: r.error.code,
                      field: r.error.field ?? null,
                      message: r.error.message,
                      suggested_fix: r.error.suggested_fix ?? null,
                      retryable: r.error.retryable,
                  }
                : null,
        })),
    };
}

export interface BulkImportArgs {
    meals: ImportRow[];
    expected_row_count: number;
    expected_total_kcal?: number;
    dry_run?: boolean;
    on_error?: "continue" | "abort";
    rows_skipped?: number;
    unmapped_columns?: string[];
    source_app?: string;
}

export interface ImportDeps {
    userId: string;
    /** The user's IANA timezone; date-only and offset-less rows resolve in it. */
    tz: string;
    /** Whether the user has actually configured a timezone, as opposed to
     *  falling back to the UTC default. A bare date or offset-less local time
     *  imported under an unconfigured timezone lands on the wrong day once the
     *  user later sets their real one, so this drives a warning. */
    tzConfigured: boolean;
    nowMs: number;
    insert(input: MealInput): Promise<MealInsertResult>;
    /** Which of these idempotency keys already exist, so a dry run can predict
     *  deduplication instead of promising creates that won't happen. */
    existingKeys(keys: string[]): Promise<Set<string>>;
    /** Which of these ids name meals the user already has. Import keys and the
     *  `auto:` keys log_meal writes live in different namespaces and hash
     *  different renderings of the same meal, so a content digest can never
     *  recognize an exported meal on the way back in — the id can. */
    existingMealIds(ids: string[]): Promise<Set<string>>;
    /** The cached food record a usda or openfoodfacts provenance tag points at,
     *  ignoring TTL, or null. Re-verifies imported tags: a null lookup (or no
     *  lookup at all) keeps those values as estimate, and never fails the row. */
    foodRecord?: RecordLookup;
}

/** Shape of a meal id in this server's own export: a Postgres uuid. Only a
 *  value of this shape can name an existing meal, so anything else found in an
 *  `id` column — a foreign app's row counter, a barcode — is dropped rather
 *  than rejected. Those files must still import, and passing a non-uuid to the
 *  id lookup would fail the whole batch on a Postgres cast error. */
const MEAL_SOURCE_ID_RE =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Lower-cased so a hand-edited file with upper-case uuids still matches both
 *  the stored id and the key a previous import wrote. */
export function normalizeSourceId(raw: string | undefined): string | null {
    if (raw === undefined) return null;
    const text = raw.trim().toLowerCase();
    return MEAL_SOURCE_ID_RE.test(text) ? text : null;
}

// ---------- Timestamp resolution ----------

function badTimestamp(
    raw: string | undefined,
    reason: string,
    fix: string,
): RowError {
    return {
        code: "invalid_logged_at",
        field: "logged_at",
        message: `logged_at ${raw === undefined ? "is missing" : `is invalid (${JSON.stringify(raw)})`}: ${reason}`,
        suggested_fix: fix,
        retryable: true,
    };
}

export interface ResolvedTimestamp {
    iso: string;
    fromBareDate: boolean;
    /** True when the profile timezone was needed to place this instant, i.e. the
     *  input was a bare date or an offset-less local time. False when the input
     *  carried its own offset and is therefore timezone-independent. */
    usedProfileTimezone: boolean;
}

/**
 * Resolve a caller-supplied timestamp to a UTC instant.
 *
 * The placement rules live in `parseLoggedAt` (src/tz.ts) and are shared with
 * the manual write tools, so the same string means the same instant whichever
 * door it comes through. What is import-specific and stays here: the per-row
 * `RowError` shaping, the "every row must be dated" rule, and the
 * 20-years-past / 48-hours-future backfill window (a manual entry is a claim
 * about a clock that has already ticked and gets a much tighter future bound).
 *
 * Note this is NOT about dedupe across the two routes: the importer stamps an
 * explicit `import:<basis>:<ordinal>` key on every row, so it never reaches the
 * `auto:<digest>` derivation log_meal uses and the two key namespaces are
 * structurally disjoint. What is shared is the calendar day the entry lands on.
 */
export function resolveLoggedAt(
    raw: string | undefined,
    tz: string,
    nowMs: number,
): { ok: true; value: ResolvedTimestamp } | { ok: false; error: RowError } {
    const parsed = parseLoggedAt(raw, tz);
    if (!parsed.ok) {
        if (parsed.reason === "missing") {
            return {
                ok: false,
                error: badTimestamp(
                    raw,
                    "a bulk import must date every row, or every undated row would land on today",
                    LOGGED_AT_FIX,
                ),
            };
        }
        return {
            ok: false,
            error: badTimestamp(
                raw!.trim(),
                loggedAtFailureReason(parsed.reason, tz),
                LOGGED_AT_FIX,
            ),
        };
    }

    const { instant, fromBareDate, usedProfileTimezone } = parsed.value;
    const t = instant.getTime();
    if (t < nowMs - MAX_PAST_MS) {
        return {
            ok: false,
            error: badTimestamp(
                raw!.trim(),
                "more than 20 years in the past",
                "Check for a two-digit or mis-parsed year.",
            ),
        };
    }
    if (t > nowMs + MAX_FUTURE_MS) {
        return {
            ok: false,
            error: badTimestamp(
                raw!.trim(),
                "more than 48 hours in the future",
                "Check for a day/month swap or a mis-parsed year.",
            ),
        };
    }

    return {
        ok: true,
        value: {
            iso: instant.toISOString(),
            fromBareDate,
            usedProfileTimezone,
        },
    };
}

// ---------- Meal type ----------

/** Lowercase, with runs of spaces and hyphens joined by underscores:
 *  "Second breakfast" and "pre-workout" become "second_breakfast" and
 *  "pre_workout". */
function canonicalMealTypeKey(raw: string): string {
    return raw
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, "_");
}

/**
 * Normalize a caller-supplied meal type. Returns null when the source had no
 * usable value, which signals the caller to infer one — blank cells and the
 * literal "n/a" must NOT silently become "snack", or a file with an empty
 * meal-type column turns into hundreds of snacks with no provenance flag.
 *
 * Accepts the nine canonical types in any case, with underscores, spaces or
 * hyphens, and a trailing plural "s" or "es" ("Lunches", "snacks"), plus the
 * aliases in MEAL_TYPE_ALIASES.
 */
export function normalizeMealType(raw: string | undefined): MealType | null {
    if (raw === undefined) return null;
    const v = raw.trim().toLowerCase();
    if (BLANK_TOKENS.has(v)) return null;
    const key = canonicalMealTypeKey(v);
    const candidates = [key, key.replace(/es$/, ""), key.replace(/s$/, "")];
    for (const c of candidates) {
        if ((MEAL_TYPES as readonly string[]).includes(c)) {
            return c as MealType;
        }
        const alias = MEAL_TYPE_ALIASES.get(c);
        if (alias !== undefined) return alias;
    }
    // Everything else (FatSecret's "other", Cronometer's user-invented group
    // names) folds into snack, the catch-all type.
    return "snack";
}

/**
 * The meal type the importer produced before the meal-type widening, frozen
 * for the content digest: exactly breakfast, lunch, dinner, snack, "snacks"
 * and "breakfasts" (trimmed, any case) kept their type; every other label,
 * "Lunches", "Dinners" and "Second breakfast" included, folded to snack.
 * Null when the cell was blank, which inferred a base type then as now.
 * Do not widen this: it is what earlier imports hashed.
 */
export function legacyMealType(raw: string | undefined): BaseMealType | null {
    if (raw === undefined) return null;
    const v = raw.trim().toLowerCase();
    if (BLANK_TOKENS.has(v)) return null;
    if (v === "snacks") return "snack";
    if (v === "breakfasts") return "breakfast";
    return (BASE_MEAL_TYPES as readonly string[]).includes(v)
        ? (v as BaseMealType)
        : "snack";
}

/** Local hour as a fraction (13.5 = 13:30) for the inference cutoffs. */
function localHourFraction(iso: string, tz: string): number {
    const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        hour12: false,
        hour: "2-digit",
        minute: "2-digit",
    }).formatToParts(new Date(iso));
    const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
    const h = get("hour") === 24 ? 0 : get("hour");
    return h + get("minute") / 60;
}

/** Infer a meal slot from local time. Always reported as inferred, never
 *  presented as if the source file said it. Only the four base types: the
 *  extra types are places in the user's own day, which a clock cannot tell. */
export function inferMealType(iso: string, tz: string): BaseMealType {
    const h = localHourFraction(iso, tz);
    if (h < 10.5) return "breakfast";
    if (h < 15) return "lunch";
    if (h < 21.5) return "dinner";
    return "snack";
}

// ---------- Description ----------

/**
 * Build a description for a row that has none. Only legitimate when the meal
 * type came from the source file (MyFitnessPal exports one aggregated row per
 * meal per day with no food column). An INFERRED meal type is not evidence of
 * what was eaten, so synthesis is refused in that case.
 */
export function synthesizeDescription(
    mealType: MealType,
    mealTypeInferred: boolean,
    sourceApp: string | undefined,
): string | null {
    if (mealTypeInferred) return null;
    const words = mealType.replace(/_/g, " ");
    const slot = words.charAt(0).toUpperCase() + words.slice(1);
    const key = (sourceApp ?? "").trim().toLowerCase();
    const label = SOURCE_APP_LABELS[key];
    return label
        ? `${slot} (imported from ${label})`
        : `${slot} (imported, no food detail in source)`;
}

// ---------- Row validation ----------

function numberError(
    field: string,
    value: number,
    max: number,
    unit: string,
): RowError {
    const tooBig = value > max;
    return {
        code: tooBig ? "value_out_of_range" : "negative_value",
        field,
        message: tooBig
            ? `${field} must be at most ${max} ${unit}; got ${value}`
            : `${field} must be at least 0; got ${value}`,
        suggested_fix: tooBig
            ? "Check for a unit mix-up or a stray digit in the source column."
            : "Omit the field rather than sending a negative value.",
        retryable: true,
    };
}

function checkMacro(
    field: string,
    value: number | undefined,
    max: number,
    unit: string,
): RowError | null {
    if (value === undefined) return null;
    if (!Number.isFinite(value)) {
        return {
            code: "value_not_finite",
            field,
            message: `${field} is not a finite number; got ${value}`,
            suggested_fix: "Omit the field when the source cell is empty.",
            retryable: true,
        };
    }
    if (value < 0 || value > max) {
        return numberError(field, value, max, unit);
    }
    return null;
}

/** Text that Postgres cannot store, which would otherwise surface as a thrown
 *  insert error mid-batch. Checked against the DECODED form because insertMeal
 *  decodes escape sequences on write. The `u` flag makes the range match only an
 *  unpaired surrogate: without it, both halves of every emoji match too. */
function unstorableText(decoded: string): boolean {
    return decoded.includes("\u0000") || /[\uD800-\uDFFF]/u.test(decoded);
}

/** The zone a row's offset-less `logged_at` is read in: its own `timezone`
 *  when it carries one, otherwise the account's. */
function resolveRowTimezone(
    row: ImportRow,
    accountTz: string,
): { ok: true; tz: string; fromRow: boolean } | { ok: false; error: RowError } {
    const rowTz = row.timezone?.trim();
    if (!rowTz) return { ok: true, tz: accountTz, fromRow: false };
    if (!validateTz(rowTz)) {
        return {
            ok: false,
            error: {
                code: "invalid_timezone",
                field: "timezone",
                message: `timezone ${JSON.stringify(rowTz)} is not a recognized IANA identifier`,
                suggested_fix:
                    'Use a value like "Europe/Kyiv", or remove the column so this row falls back to the account\'s timezone.',
                retryable: true,
            },
        };
    }
    return { ok: true, tz: rowTz, fromRow: true };
}

interface ResolvedMealType {
    mealType: MealType;
    /** What the content digest hashes; see `legacyMealType`. */
    legacyType: BaseMealType;
    inferred: boolean;
}

/** The meal type from the source cell, or one inferred from the local time. */
function resolveMealType(
    raw: string | undefined,
    iso: string,
    tz: string,
): ResolvedMealType {
    const mealType = normalizeMealType(raw);
    // Null exactly when mealType is (same blank tokens), so an inferred row
    // hashes the inferred base type, as it always did.
    const legacyType = legacyMealType(raw);
    if (mealType === null || legacyType === null) {
        const inferredType = inferMealType(iso, tz);
        return {
            mealType: inferredType,
            legacyType: inferredType,
            inferred: true,
        };
    }
    return { mealType, legacyType, inferred: false };
}

interface ResolvedDescription {
    description: string;
    /** The description the content digest hashes; see `digest_basis`. */
    digestDescription: string;
    synthesized: boolean;
}

/** The row's own description, or a synthesized one. Null when it has neither. */
function resolveDescription(
    raw: string | undefined,
    type: ResolvedMealType,
    sourceApp: string | undefined,
): ResolvedDescription | null {
    const description = raw?.trim();
    if (description !== undefined && description !== "") {
        return {
            description,
            digestDescription: description,
            synthesized: false,
        };
    }
    const synthetic = synthesizeDescription(
        type.mealType,
        type.inferred,
        sourceApp,
    );
    if (synthetic === null) return null;
    return {
        description: synthetic,
        // Not inferred here, so this cannot be null.
        digestDescription:
            synthesizeDescription(type.legacyType, false, sourceApp) ??
            synthetic,
        synthesized: true,
    };
}

/** Why the row's text cannot be stored, or null when it can. */
function checkText(
    description: string,
    notes: string | undefined,
): RowError | null {
    // Validate against what will actually be stored: insertMeal applies
    // decodeEscapeSequences on write, so a literal "\u0000" becomes a real NUL
    // there. We deliberately do NOT pass the decoded value on — decoding here
    // too would double-decode and would desynchronize the digest from the
    // value log_meal hashes for the same meal.
    const decodedDescription = decodeEscapeSequences(description);
    const decodedNotes =
        notes === undefined ? undefined : decodeEscapeSequences(notes);

    if (decodedDescription.length > MAX_DESCRIPTION_CHARS) {
        return {
            code: "text_too_long",
            field: "description",
            message: `description must be at most ${MAX_DESCRIPTION_CHARS} characters; got ${decodedDescription.length}`,
            suggested_fix: "Move detail into notes.",
            retryable: true,
        };
    }
    if (decodedNotes !== undefined && decodedNotes.length > MAX_NOTES_CHARS) {
        return {
            code: "text_too_long",
            field: "notes",
            message: `notes must be at most ${MAX_NOTES_CHARS} characters; got ${decodedNotes.length}`,
            suggested_fix: "Trim the source text.",
            retryable: true,
        };
    }
    if (
        unstorableText(decodedDescription) ||
        (decodedNotes !== undefined && unstorableText(decodedNotes))
    ) {
        return {
            code: "unstorable_text",
            field: unstorableText(decodedDescription) ? "description" : "notes",
            message:
                "text contains a null byte or an unpaired surrogate, which cannot be stored",
            suggested_fix:
                "Strip control characters from the source before importing.",
            retryable: true,
        };
    }
    return null;
}

/** The first nutrient that is out of bounds, or null when all are fine. */
function checkNutrients(row: ImportRow): RowError | null {
    for (const [field, value, max, unit] of [
        ["calories", row.calories, MAX_CALORIES, "kcal"],
        ["protein_g", row.protein_g, MAX_MACRO_G, "g"],
        ["carbs_g", row.carbs_g, MAX_MACRO_G, "g"],
        ["fat_g", row.fat_g, MAX_MACRO_G, "g"],
        ["saturated_fat_g", row.saturated_fat_g, MAX_MACRO_G, "g"],
        ["trans_fat_g", row.trans_fat_g, MAX_MACRO_G, "g"],
        ["fiber_g", row.fiber_g, MAX_MACRO_G, "g"],
        ["sugar_g", row.sugar_g, MAX_MACRO_G, "g"],
        ["added_sugar_g", row.added_sugar_g, MAX_MACRO_G, "g"],
        ["alcohol_g", row.alcohol_g, MAX_ALCOHOL_G, "g"],
        // The one row whose unit is not "g". numberError renders this unit into
        // the message, so a caffeine bound must never report grams.
        ["caffeine_mg", row.caffeine_mg, MAX_CAFFEINE_MG, "mg"],
        ["sodium_mg", row.sodium_mg, MAX_SODIUM_MG, "mg"],
    ] as const) {
        const err = checkMacro(field, value, max, unit);
        if (err) return err;
    }
    // Added sugars are part of total sugars. Only binds when the row carries
    // both — an import has no stored meal to compare a lone value against.
    // Never clamped: either figure could be the wrong one.
    const addedSugarMessage = addedSugarError(row.added_sugar_g, row.sugar_g);
    if (addedSugarMessage) {
        return {
            code: "added_sugar_exceeds_sugar",
            field: "added_sugar_g",
            message: addedSugarMessage,
            suggested_fix:
                "The added-sugar and total-sugar columns may be mapped the wrong way round; a row without added_sugar_g imports with added sugar not recorded.",
            retryable: true,
        };
    }
    return null;
}

/** The meal to insert. A nutrient the row does not carry stays absent. */
function buildMealInput(
    row: ImportRow,
    description: string,
    mealType: MealType,
    loggedAt: string,
): MealInput {
    const input: MealInput = {
        description,
        meal_type: mealType,
        logged_at: loggedAt,
    };
    // Rounded here rather than left to insertMeal so the dry-run echo and the
    // per-row report show the number that will actually be stored — a fitness
    // export's kcal column is routinely fractional (Cronometer's always is).
    if (row.calories !== undefined)
        input.calories = toStoredInteger(row.calories);
    if (row.protein_g !== undefined) input.protein_g = row.protein_g;
    if (row.carbs_g !== undefined) input.carbs_g = row.carbs_g;
    if (row.fat_g !== undefined) input.fat_g = row.fat_g;
    if (row.saturated_fat_g !== undefined)
        input.saturated_fat_g = row.saturated_fat_g;
    if (row.trans_fat_g !== undefined) input.trans_fat_g = row.trans_fat_g;
    if (row.fiber_g !== undefined) input.fiber_g = row.fiber_g;
    if (row.sugar_g !== undefined) input.sugar_g = row.sugar_g;
    if (row.added_sugar_g !== undefined)
        input.added_sugar_g = row.added_sugar_g;
    // Stored unconditionally. alcohol_tracking_enabled hides alcohol from the
    // rendered output; it must never suppress the write.
    if (row.alcohol_g !== undefined) input.alcohol_g = row.alcohol_g;
    // Also unconditional, but for a different reason: caffeine has no opt-in
    // flag at all — no caffeine_tracking_enabled, no tool pair, nothing for the
    // importer to consult. Where alcohol is written despite a flag that could
    // have gated it, caffeine simply has no gate. Suppression is data-driven on
    // the read side (a caffeine line appears only once some value is > 0), so a
    // meal that never carried caffeine stays NULL rather than becoming a 0 that
    // would drag every average down.
    if (row.caffeine_mg !== undefined) input.caffeine_mg = row.caffeine_mg;
    if (row.sodium_mg !== undefined) input.sodium_mg = row.sodium_mg;
    if (row.notes !== undefined) input.notes = row.notes;
    return input;
}

export function validateRow(
    row: ImportRow,
    index: number,
    deps: Pick<ImportDeps, "tz" | "nowMs">,
    sourceApp: string | undefined,
): RowValidation {
    const clientRowId = row.client_row_id ?? null;
    const fail = (error: RowError): RowValidation => ({
        ok: false,
        index,
        source_line: row.source_line,
        client_row_id: clientRowId,
        error,
    });

    if (!Number.isInteger(row.source_line) || (row.source_line as number) < 1) {
        return fail({
            code: "invalid_source_line",
            field: "source_line",
            message: `source_line must be an integer >= 1; got ${row.source_line}`,
            suggested_fix:
                "Send the 1-based line number of this row in the original file.",
            retryable: true,
        });
    }

    const zone = resolveRowTimezone(row, deps.tz);
    if (!zone.ok) return fail(zone.error);

    const ts = resolveLoggedAt(row.logged_at, zone.tz, deps.nowMs);
    if (!ts.ok) return fail(ts.error);

    const type = resolveMealType(row.meal_type, ts.value.iso, zone.tz);
    const text = resolveDescription(row.description, type, sourceApp);
    if (text === null) {
        return fail({
            code: "missing_description",
            field: "description",
            message:
                "description is required and could not be synthesized: this row has neither a food name nor a meal type from the source file",
            suggested_fix:
                "Map a food-name column, or supply meal_type so the row can be labelled by meal.",
            retryable: true,
        });
    }

    const valueError =
        checkText(text.description, row.notes) ?? checkNutrients(row);
    if (valueError) return fail(valueError);

    return {
        ok: true,
        index,
        source_line: row.source_line,
        client_row_id: clientRowId,
        resolved: {
            input: buildMealInput(
                row,
                text.description,
                type.mealType,
                ts.value.iso,
            ),
            source_id: normalizeSourceId(row.source_id),
            meal_type_inferred: type.inferred,
            description_synthesized: text.synthesized,
            logged_at_from_bare_date: ts.value.fromBareDate,
            logged_at_used_profile_tz: ts.value.usedProfileTimezone,
            logged_at_used_row_timezone:
                zone.fromRow && ts.value.usedProfileTimezone,
            provenance: importedProvenance(row),
            digest_basis: {
                meal_type: type.legacyType,
                description: text.digestDescription,
            },
        },
    };
}

/** Record reads in flight at once while an import prefetches its records. */
const RECORD_PREFETCH_CONCURRENCY = 8;

/** The records reverifyImported will look up for a row: those behind a
 *  record-backed tag with a value, and an amount in source_detail to check it
 *  against. */
function recordsToLookUp(row: ResolvedRow): [RecordSource, string][] {
    const detail = row.provenance?.detail ?? null;
    const records: [RecordSource, string][] = [];
    for (const [key, tag] of Object.entries(row.provenance?.sources ?? {})) {
        if (!tag || row.input[key as MealNutrientKey] == null) continue;
        if (tag.s !== "usda" && tag.s !== "openfoodfacts") continue;
        if (tag.ref === undefined) continue;
        if (detail?.[detailKey(tag.s, tag.ref)]) records.push([tag.s, tag.ref]);
    }
    return records;
}

/**
 * Re-verifies the imported provenance of each row against the stored food
 * records (src/provenance.ts reverifyImported) and writes the result onto the
 * row's input. A row without provenance keeps nothing, so its write records
 * none. Returns how many record-backed labels did not re-verify.
 */
async function reverifyRows(
    rows: ResolvedRow[],
    lookup: RecordLookup | undefined,
): Promise<number> {
    // One memo for the whole import: each distinct record is read once however
    // many rows name it. The distinct set is read up front, a few at a time, so
    // the row loop below finds every record already in hand.
    const lookupRecord = memoizeRecordLookup(lookup ?? (async () => null));
    const distinct = new Map<string, [RecordSource, string]>();
    for (const row of rows) {
        for (const record of recordsToLookUp(row)) {
            distinct.set(detailKey(...record), record);
        }
    }
    const pairs = [...distinct.values()];
    for (let i = 0; i < pairs.length; i += RECORD_PREFETCH_CONCURRENCY) {
        await Promise.all(
            pairs
                .slice(i, i + RECORD_PREFETCH_CONCURRENCY)
                .map(([source, id]) => lookupRecord(source, id)),
        );
    }
    let downgraded = 0;
    for (const row of rows) {
        if (!row.provenance) continue;
        const result = await reverifyImported({
            sources: row.provenance.sources,
            detail: row.provenance.detail,
            values: row.input,
            lookup: lookupRecord,
        });
        row.input.nutrient_sources = result.sources;
        row.input.source_detail = result.detail;
        downgraded += result.downgraded;
    }
    return downgraded;
}

// ---------- Idempotency keys ----------

function sha256Hex(parts: (string | number | null | undefined)[]): string {
    return new Bun.CryptoHasher("sha256")
        .update(parts.map((p) => p ?? "").join("\u0000"))
        .digest("hex");
}

/** The meal type as the content digest sees it: a base type as is, anything
 *  wider as 'snack', which is what every such type stored as before the
 *  widening. Frozen with rowContentDigest; see the comment there. */
function digestMealType(mealType: MealType): BaseMealType {
    return isBaseMealType(mealType) ? mealType : "snack";
}

/** Content digest of a resolved row. Excludes source_line so that re-exporting
 *  a file with lines added or removed still dedupes against a prior import. */
export function rowContentDigest(
    userId: string,
    input: MealInput,
    basis?: { meal_type: BaseMealType; description: string },
): string {
    // DO NOT ADD saturated_fat_g, trans_fat_g, fiber_g, sugar_g, added_sugar_g,
    // alcohol_g, caffeine_mg OR sodium_mg TO THIS ARRAY.
    //
    // The list below is not "the fields of a meal" — it is a frozen positional
    // hash input. Appending to it changes the digest of every row hashed from
    // now on, so the keys a user's next import produces would no longer match
    // the keys their previous import wrote, and re-importing an already-imported
    // file would create a full set of duplicates instead of a clean no-op.
    // deriveIdempotencyKey in src/supabase.ts is frozen for the same reason and
    // must stay in step with this one.
    //
    // The accepted cost: two meals differing ONLY in saturated or trans fat,
    // fiber, sugar, alcohol, caffeine or sodium collapse to one. Dedup stability is worth more than that precision here,
    // and a caller that needs the rows kept apart can pass an explicit
    // idempotency_key.
    //
    // meal_type and description are hashed as the importer before the
    // meal-type widening produced them (`basis`, from legacyMealType): a row a
    // file labelled "Second breakfast", "Lunches" or "Pre-workout" stored and
    // hashed as 'snack', with a synthesized description to match, in every
    // earlier import. Hashing the new values would give that row a new key
    // and a replay of the same file would insert it again. Frozen: do not
    // hash the stored type. Without a basis (a row built outside resolveRow)
    // the stored type is folded by digestMealType.
    return sha256Hex([
        userId,
        basis ? basis.description : input.description,
        basis ? basis.meal_type : digestMealType(input.meal_type),
        input.calories,
        input.protein_g,
        input.carbs_g,
        input.fat_g,
        input.notes,
        input.logged_at,
    ]);
}

/**
 * Assign explicit idempotency keys, appending an occurrence ordinal so that N
 * genuinely identical rows in one call produce N rows rather than collapsing to
 * one. Replaying the same payload regenerates the same ordinals, so a re-import
 * still dedupes completely.
 *
 * A row that carries a usable `source_id` keys on that id instead of on its
 * content. The id survives everything the content digest does not: the export
 * renders `logged_at` as second-precision local wall time and the importer
 * re-resolves it, so the two digests of one meal differ by construction. Keying
 * on the id also keeps two meals that happen to be identical apart.
 *
 * The `src:` marker cannot collide with a content digest, which is always 64
 * hex characters.
 *
 * Returns the count of rows that duplicated an earlier row in this batch —
 * worth surfacing, since it usually means the caller's parser emitted a row
 * twice, or that a hand-edited file repeated an id.
 */
export function assignIdempotencyKeys(
    userId: string,
    rows: ResolvedRow[],
): { duplicateRowsInFile: number } {
    const seen = new Map<string, number>();
    let duplicateRowsInFile = 0;
    for (const row of rows) {
        const basis =
            row.source_id !== null
                ? `src:${row.source_id}`
                : rowContentDigest(userId, row.input, row.digest_basis);
        const ordinal = seen.get(basis) ?? 0;
        seen.set(basis, ordinal + 1);
        if (ordinal > 0) duplicateRowsInFile++;
        row.input.idempotency_key = `import:${basis}:${ordinal}`;
    }
    return { duplicateRowsInFile };
}

// ---------- Batch integrity ----------

export interface BatchCheckResult {
    errors: RowError[];
    warnings: string[];
}

/** Rows whose calories are absent, as opposed to a real 0. */
function countWithoutCalories(rows: ImportRow[]): number {
    return rows.filter((r) => r.calories === undefined || r.calories === null)
        .length;
}

/** Checks that the rows come in file order with no line repeated, and counts
 *  the source lines missing between them. */
function checkSourceLines(rows: ImportRow[]): {
    errors: RowError[];
    interiorGaps: number;
} {
    const errors: RowError[] = [];
    // Unique and strictly increasing, not contiguous: blank lines, header rows,
    // and deliberately-skipped rows all create legitimate gaps.
    let previous = 0;
    let interiorGaps = 0;
    for (const [i, row] of rows.entries()) {
        const line = row.source_line;
        if (!Number.isInteger(line) || line < 1) continue; // per-row check reports it
        if (i > 0) {
            if (line === previous) {
                errors.push({
                    code: "duplicate_source_line",
                    field: "source_line",
                    message: `source_line ${line} appears more than once`,
                    suggested_fix:
                        "Every row must carry its own line number from the source file.",
                    retryable: true,
                });
            } else if (line < previous) {
                errors.push({
                    code: "source_line_out_of_order",
                    field: "source_line",
                    message: `source_line ${line} follows ${previous}; rows must be in file order`,
                    suggested_fix: "Send rows in the order they appear.",
                    retryable: true,
                });
            } else if (line > previous + 1) {
                interiorGaps += line - previous - 1;
            }
        }
        previous = line;
    }
    return { errors, interiorGaps };
}

/**
 * Batch-level integrity gate. Detects a caller that dropped, duplicated, or
 * scrambled rows relative to its own source file.
 *
 * This carries NO security weight: the control totals arrive in the same
 * payload as the rows they describe, so an adversary simply makes them agree.
 * It catches mistakes, not attackers.
 */
export function checkBatch(
    rows: ImportRow[],
    opts: {
        expected_row_count: number;
        expected_total_kcal?: number;
        rows_skipped?: number;
        unmapped_columns?: string[];
    },
): BatchCheckResult {
    const errors: RowError[] = [];
    const warnings: string[] = [];

    if (rows.length !== opts.expected_row_count) {
        errors.push({
            code: "row_count_mismatch",
            field: "expected_row_count",
            message: `expected_row_count is ${opts.expected_row_count} but ${rows.length} rows were sent`,
            suggested_fix:
                "expected_row_count must count the rows in THIS call, not the whole file.",
            retryable: true,
        });
    }

    const sourceLines = checkSourceLines(rows);
    errors.push(...sourceLines.errors);
    const { interiorGaps } = sourceLines;

    // A LEADING offset is not a gap — every CSV has a header, and a chunked
    // import starts partway through the file.
    const skipped = opts.rows_skipped ?? 0;
    if (interiorGaps > skipped) {
        warnings.push(
            `${interiorGaps} source line(s) are missing between the rows sent, but rows_skipped is ${skipped}. Some rows may have been dropped.`,
        );
    }

    const withoutCalories = countWithoutCalories(rows);
    if (opts.expected_total_kcal === undefined) {
        warnings.push(
            "No expected_total_kcal was supplied, so the calorie control total was not verified.",
        );
    } else if (withoutCalories > 0) {
        warnings.push(
            `Calorie control total not verified: ${withoutCalories} row(s) have no calories.`,
        );
    } else {
        const sum = rows.reduce((acc, r) => acc + (r.calories ?? 0), 0);
        const tolerance = Math.max(
            1,
            KCAL_TOLERANCE_FRACTION * opts.expected_total_kcal,
        );
        if (Math.abs(sum - opts.expected_total_kcal) > tolerance) {
            errors.push({
                code: "kcal_total_mismatch",
                field: "expected_total_kcal",
                message: `expected_total_kcal is ${opts.expected_total_kcal} but the rows sum to ${sum}`,
                suggested_fix:
                    "Recompute the total from the source file rows in this call.",
                retryable: true,
            });
        }
    }

    if (opts.unmapped_columns && opts.unmapped_columns.length > 0) {
        warnings.push(
            `Unmapped source columns were reported and not imported: ${opts.unmapped_columns.join(", ")}.`,
        );
    }

    return { errors, warnings };
}

// ---------- Summary text ----------

/** One clause of the counts sentence, or "" when there is nothing to count. */
function countClause(count: number, label: string): string {
    return count > 0 ? `, ${count} ${label}` : "";
}

/** The first few failed rows with their fixes, and how to retry them. */
function failureLines(results: ImportResultRow[]): string[] {
    const failures = results.filter((r) => r.error !== null);
    if (failures.length === 0) return [];
    const shown = failures.slice(0, 5);
    const lines = shown.map(
        (f) =>
            `  line ${f.source_line}: ${f.error!.message}` +
            (f.error!.suggested_fix ? ` ${f.error!.suggested_fix}` : ""),
    );
    if (failures.length > shown.length) {
        lines.push(`  ...and ${failures.length - shown.length} more.`);
    }
    lines.push(
        "Re-call with only the corrected rows; rows already imported will be skipped automatically.",
    );
    return lines;
}

export function buildSummaryText(result: ImportResult): string {
    const s = result.summary;
    const lines: string[] = [];
    const prefix = result.dry_run ? "Dry run: " : "";

    // A batch-gate failure returns no per-row results; the reason is in warnings.
    if (result.results.length === 0) {
        return [
            `${prefix}Nothing was imported: the batch failed its integrity check.`,
            ...result.warnings.map((w) => `Note: ${w}`),
        ].join("\n");
    }

    if (result.dry_run) {
        lines.push(
            `${prefix}${s.would_create} of ${s.total} row(s) would be imported` +
                countClause(s.deduplicated, "already logged") +
                countClause(s.failed, "would fail") +
                ". Nothing was written.",
        );
    } else {
        lines.push(
            `Imported ${s.created} of ${s.total} row(s)` +
                countClause(s.deduplicated, "already logged (skipped)") +
                countClause(s.failed, "failed") +
                countClause(s.not_attempted, "not attempted") +
                ".",
        );
    }

    lines.push(...failureLines(result.results));

    for (const w of result.warnings) lines.push(`Note: ${w}`);
    return lines.join("\n");
}

// ---------- Orchestration ----------

function emptySummary(total: number, skippedByCaller: number): ImportSummary {
    return {
        total,
        created: 0,
        deduplicated: 0,
        would_create: 0,
        failed: 0,
        not_attempted: 0,
        duplicate_rows_in_file: 0,
        rows_without_calories: 0,
        skipped_by_caller: skippedByCaller,
    };
}

function resultRow(
    v: RowValidation,
    status: RowStatus,
    mealId: string | null,
): ImportResultRow {
    const base = {
        index: v.index,
        source_line: v.source_line,
        client_row_id: v.client_row_id,
        status,
        meal_id: mealId,
    };
    if (v.ok) {
        return {
            ...base,
            description: v.resolved.input.description,
            logged_at: v.resolved.input.logged_at ?? null,
            meal_type: v.resolved.input.meal_type,
            meal_type_inferred: v.resolved.meal_type_inferred,
            description_synthesized: v.resolved.description_synthesized,
            logged_at_from_bare_date: v.resolved.logged_at_from_bare_date,
            error: null,
        };
    }
    return {
        ...base,
        description: null,
        logged_at: null,
        meal_type: null,
        meal_type_inferred: false,
        description_synthesized: false,
        logged_at_from_bare_date: false,
        error: v.error,
    };
}

/** Notes on values the importer filled in because the source had none. */
function inferenceWarnings(okRows: ValidRow[]): string[] {
    const warnings: string[] = [];
    const inferred = okRows.filter((v) => v.resolved.meal_type_inferred).length;
    if (inferred > 0) {
        warnings.push(
            `${inferred} row(s) had no meal type in the source; it was inferred from the time of day.`,
        );
    }
    const synthesized = okRows.filter(
        (v) => v.resolved.description_synthesized,
    ).length;
    if (synthesized > 0) {
        warnings.push(
            `${synthesized} row(s) had no food name in the source; a placeholder description was used.`,
        );
    }
    const bareDates = okRows.filter(
        (v) => v.resolved.logged_at_from_bare_date,
    ).length;
    if (bareDates > 0) {
        warnings.push(
            `${bareDates} row(s) had a date but no time; they were logged at local noon.`,
        );
    }
    return warnings;
}

/** The warning for rows placed using the UTC default of an account whose
 *  timezone was never set; empty when no row depended on it. */
function unsetTimezoneWarnings(okRows: ValidRow[], dryRun: boolean): string[] {
    // An unconfigured timezone silently means UTC. Rows that carried their own
    // offset are unaffected, but a bare date or a local time had to be placed
    // using that default — and once the user sets their real timezone, those
    // instants re-read in it. Times shift by the whole offset, and rows near
    // either edge of the day change date: a 01:00 row imported as UTC reads as
    // the previous day in Los Angeles, a 23:30 row as the next day in Tokyo.
    const tzDependent = okRows.filter(
        (v) =>
            v.resolved.logged_at_used_profile_tz &&
            !v.resolved.logged_at_used_row_timezone,
    ).length;
    if (tzDependent === 0) return [];
    // The remedy differs by path. After a real import, re-importing is the
    // wrong fix: the idempotency key hashes the resolved instant, so the
    // same rows resolved in a new timezone get new keys and land twice.
    return [
        dryRun
            ? `Your timezone is not set, so ${tzDependent} row(s) without an explicit UTC offset would be placed using UTC. ` +
              `Set your timezone (set_timezone) and repeat this dry run before importing.`
            : `Your timezone is not set, so ${tzDependent} row(s) without an explicit UTC offset were placed using UTC. ` +
              `Changing the timezone later moves them — by the offset for times of day, and to an adjacent day for anything logged near midnight. ` +
              `Re-importing them after a timezone change can add them a second time, so delete these rows first if they need to move.`,
    ];
}

/** The id of the meal this row already IS, when it names one the user still
 *  has. Such a row is never written: its meal predates the export, so
 *  inserting would duplicate it under a fresh id. Checked identically on
 *  both paths so a dry run predicts exactly what the real run does. */
function storedMealId(v: ValidRow, existingIds: Set<string>): string | null {
    const id = v.resolved.source_id;
    return id !== null && existingIds.has(id) ? id : null;
}

interface RowOutcomes {
    results: ImportResultRow[];
    /** Rows left untouched because their source_id names a stored meal. */
    matchedBySourceId: number;
}

/** The dry-run path: what writeRows would do. Counts into `summary`. */
function predictRows(
    okRows: ValidRow[],
    existingKeys: Set<string>,
    existingIds: Set<string>,
    summary: ImportSummary,
): RowOutcomes {
    const results: ImportResultRow[] = [];
    let matchedBySourceId = 0;
    for (const v of okRows) {
        const key = v.resolved.input.idempotency_key!;
        const storedId = storedMealId(v, existingIds);
        if (storedId !== null) matchedBySourceId++;
        if (storedId !== null || existingKeys.has(key)) {
            summary.deduplicated++;
            results.push(resultRow(v, "would_deduplicate", storedId));
        } else {
            summary.would_create++;
            results.push(resultRow(v, "would_create", null));
        }
    }
    return { results, matchedBySourceId };
}

/** Insert one row, reporting a failed write rather than throwing. Counts into
 *  `summary`. */
async function insertRow(
    v: ValidRow,
    deps: ImportDeps,
    summary: ImportSummary,
): Promise<ImportResultRow> {
    try {
        const { meal, deduplicated } = await deps.insert(v.resolved.input);
        if (deduplicated) summary.deduplicated++;
        else summary.created++;
        return resultRow(v, deduplicated ? "deduplicated" : "created", meal.id);
    } catch (e) {
        // The driver's text is logged, not returned: it can carry
        // Postgres internals the caller can't act on. JSON-escaped so
        // it can't forge log lines; no user id.
        console.warn(
            `[import] insert_failed line ${v.source_line}: ${JSON.stringify(e instanceof Error ? e.message : String(e))}`,
        );
        summary.failed++;
        return {
            ...resultRow(v, "failed", null),
            error: {
                code: "insert_failed",
                message: "Database write failed for this row.",
                suggested_fix:
                    "Re-call with this row; rows already imported will be skipped.",
                retryable: true,
            },
        };
    }
}

/** Write the rows one at a time, in order. Under `on_error: "abort"` the rows
 *  after a failed write are reported as not attempted. Counts into `summary`. */
async function writeRows(
    okRows: ValidRow[],
    existingIds: Set<string>,
    deps: ImportDeps,
    onError: "continue" | "abort",
    summary: ImportSummary,
): Promise<RowOutcomes> {
    const results: ImportResultRow[] = [];
    let matchedBySourceId = 0;
    let aborted = false;
    for (const v of okRows) {
        if (aborted) {
            summary.not_attempted++;
            results.push(resultRow(v, "not_attempted", null));
            continue;
        }
        const storedId = storedMealId(v, existingIds);
        if (storedId !== null) {
            matchedBySourceId++;
            summary.deduplicated++;
            results.push(resultRow(v, "deduplicated", storedId));
            continue;
        }
        const result = await insertRow(v, deps, summary);
        results.push(result);
        if (result.status === "failed" && onError === "abort") aborted = true;
    }
    return { results, matchedBySourceId };
}

function importStatus(summary: ImportSummary): ImportResult["status"] {
    const landed =
        summary.created + summary.deduplicated + summary.would_create;
    if (landed === 0) return "failed";
    return summary.failed > 0 ? "partial_success" : "success";
}

/**
 * Validate and (unless dry_run) write a batch of meal rows.
 *
 * Never sets isError on the caller's behalf and never throws for row-level
 * problems: the per-row report is the product, and an isError result would let
 * hosts drop the structuredContent that carries it.
 *
 * `on_error: "abort"` is validation-scoped. Writes are not transactional —
 * there is no transaction available through supabase-js here — so once writing
 * begins, a database failure leaves earlier rows saved. Remaining rows are
 * reported as not_attempted rather than silently omitted.
 */
export async function runImport(
    args: BulkImportArgs,
    deps: ImportDeps,
): Promise<ImportResult> {
    const rows = args.meals;
    const dryRun = args.dry_run ?? false;
    const onError = args.on_error ?? "continue";
    const skippedByCaller = args.rows_skipped ?? 0;
    const summary = emptySummary(rows.length, skippedByCaller);
    summary.rows_without_calories = countWithoutCalories(rows);

    // Enforced here rather than in the Zod schema so the caller still gets the
    // structured report; a schema rejection never reaches this handler.
    if (rows.length === 0 || rows.length > MAX_ROWS_PER_CALL) {
        return {
            status: "failed",
            dry_run: dryRun,
            summary,
            warnings: [
                `A single call must carry 1 to ${MAX_ROWS_PER_CALL} rows; got ${rows.length}. Split the file into chunks, keeping all rows for one calendar date together.`,
            ],
            results: [],
        };
    }

    // Batch integrity first: a count or total mismatch means no row can be
    // trusted, so this aborts regardless of on_error.
    const batch = checkBatch(rows, {
        expected_row_count: args.expected_row_count,
        expected_total_kcal: args.expected_total_kcal,
        rows_skipped: skippedByCaller,
        unmapped_columns: args.unmapped_columns,
    });
    if (batch.errors.length > 0) {
        return {
            status: "failed",
            dry_run: dryRun,
            summary,
            warnings: [
                ...batch.warnings,
                ...batch.errors.map((e) => e.message),
            ],
            results: [],
        };
    }

    const validations = rows.map((row, i) =>
        validateRow(row, i, deps, args.source_app),
    );
    const okRows = validations.filter((v): v is ValidRow => v.ok);
    summary.failed = validations.length - okRows.length;

    const warnings = [...batch.warnings, ...inferenceWarnings(okRows)];
    if (!deps.tzConfigured) {
        warnings.push(...unsetTimezoneWarnings(okRows, dryRun));
    }

    if (onError === "abort" && summary.failed > 0) {
        summary.not_attempted = okRows.length;
        return {
            status: "failed",
            dry_run: dryRun,
            summary,
            warnings,
            results: validations.map((v) =>
                resultRow(v, v.ok ? "not_attempted" : "failed", null),
            ),
        };
    }

    const { duplicateRowsInFile } = assignIdempotencyKeys(
        deps.userId,
        okRows.map((v) => v.resolved),
    );
    summary.duplicate_rows_in_file = duplicateRowsInFile;
    if (duplicateRowsInFile > 0) {
        warnings.push(
            `${duplicateRowsInFile} row(s) are exact duplicates of another row in this batch; each was imported as a separate meal.`,
        );
    }

    const keys = okRows.map((v) => v.resolved.input.idempotency_key!);
    const sourceIds = [
        ...new Set(
            okRows
                .map((v) => v.resolved.source_id)
                .filter((id): id is string => id !== null),
        ),
    ];
    const [existing, existingIds] = await Promise.all([
        deps.existingKeys(keys),
        deps.existingMealIds(sourceIds),
    ]);

    // Re-verify only the rows this run will write. A row that deduplicates is
    // never inserted, so its record lookups are skipped and its labels are not
    // counted. Provenance does not touch the idempotency keys, so the dedupe
    // decisions above do not depend on it.
    const toWrite = okRows.filter(
        (v) =>
            storedMealId(v, existingIds) === null &&
            !existing.has(v.resolved.input.idempotency_key!),
    );
    const downgraded = await reverifyRows(
        toWrite.map((v) => v.resolved),
        deps.foodRecord,
    );
    if (downgraded > 0) {
        warnings.push(
            `${downgraded} nutrient value(s) could not be matched to their food record again and were written as estimates.`,
        );
    }

    const byIndex = new Map<number, ImportResultRow>();
    for (const v of validations) {
        if (!v.ok) byIndex.set(v.index, resultRow(v, "failed", null));
    }

    const outcome = dryRun
        ? predictRows(okRows, existing, existingIds, summary)
        : await writeRows(okRows, existingIds, deps, onError, summary);
    for (const r of outcome.results) byIndex.set(r.index, r);

    // Worth stating plainly: a user restoring a backup sees created: 0 and
    // needs to know that means "already there", not "nothing happened".
    if (outcome.matchedBySourceId > 0) {
        warnings.push(
            `${outcome.matchedBySourceId} row(s) are meals you already have — they were matched by the id in the file and left untouched, not written again.`,
        );
    }

    return {
        status: importStatus(summary),
        dry_run: dryRun,
        summary,
        warnings,
        results: rows.map(
            (_, i) =>
                byIndex.get(i) ?? resultRow(validations[i]!, "failed", null),
        ),
    };
}
