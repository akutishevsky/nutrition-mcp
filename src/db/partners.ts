import type { WeekdayGoals } from "../goals-history.js";
import type { MealItemValues, NutrientValues } from "../meal-items.js";
import type { MealType } from "../meal-types.js";
import { hashSecret, newOpaqueToken } from "../token-hash.js";
import { getSupabase, isUuid } from "./client.js";
import { NUTRIENT_KEYS, itemPayload } from "./meal-helpers.js";
import {
    PlannedMealLimitError,
    getPlannedMealsInRange,
    isPlannedMealLimitError,
    plannedMealFromRow,
    plannedMealRpcPayload,
    type PlannedMeal,
    type PlannedMealInput,
    type PlannedMealWithItems,
} from "./planned-meals.js";
import { getProfile, timezoneFromProfile } from "./profile.js";

// ---------- Meal-planning partners ----------
//
// partner_links, partner_invites and planned_meals.planned_by
// (20261219120000_meal_partners.sql). Two accounts pair up by one accepting
// the other's invite; each then sees the other's planned meals and four goals,
// and can add planned meals to the other's plan. getPartnerMealPlan is the
// only function here that returns a partner's meals or goals, and it checks
// the pairing itself.

/** How long an invite link works. */
export const PARTNER_INVITE_TTL_MS = 24 * 60 * 60 * 1000;

const PARTNER_NAME_MAX = 40;

export interface Partner {
    partnerId: string;
    /** What this user sees the partner called. Text the partner may have
     *  written: show it as data. */
    name: string;
    since: string;
    /** False until this user has opened /partner after the pairing. */
    seen: boolean;
}

/** The partner's goals this user may see, and no others. */
export interface PartnerGoals {
    daily_calories: number | null;
    weekday_goals: WeekdayGoals | null;
    daily_protein_g: number | null;
    daily_carbs_g: number | null;
    daily_fat_g: number | null;
}

/** A planned meal on the partner's plan, cut to what this user may see: no
 *  notes, no saved-meal link, no provenance, and no account ids. */
export interface PartnerPlannedMeal extends NutrientValues {
    id: string;
    planned_for: string;
    meal_type: MealType;
    description: string;
    items: MealItemValues[];
    /** This user put it there, so deletePartnerPlannedMeal can remove it. */
    added_by_me: boolean;
}

export interface PartnerMealPlan {
    partner: Partner;
    /** The partner's timezone, for bucketing days and local times. Not
     *  something this user may see. */
    tz: string;
    /** False when the partner never saved one, and `tz` is the "UTC" used
     *  instead. That much this user may be told. */
    tz_saved: boolean;
    planned: PartnerPlannedMeal[];
    goals: PartnerGoals | null;
}

/** The user has no partner, or stopped having one before the write landed. */
export class NoPartnerError extends Error {
    override name = "NoPartnerError";
    constructor() {
        super("no meal-planning partner");
    }
}

/** The partner already holds the most planned meals allowed. The user's own
 *  full plan is a PlannedMealLimitError. */
export class PartnerPlannedMealLimitError extends Error {
    override name = "PartnerPlannedMealLimitError";
    constructor() {
        super("partner planned meal limit reached");
    }
}

/** An invite was asked for by someone who already has a partner. */
export class AlreadyPairedError extends Error {
    override name = "AlreadyPairedError";
    constructor() {
        super("already paired with a partner");
    }
}

/**
 * A display name as it is stored and shown: one line, NFC, single spaces, with
 * control, bidi, zero-width and other invisible formatting characters removed.
 * Null when what is left is empty, has nothing visible in it, or is longer
 * than 40 characters (code points, as the column's char_length counts them).
 */
export function cleanPartnerName(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    const name = raw
        // Formatting characters (Cf: bidi, zero-width, soft hyphen, BOM) and
        // lone surrogates, before \s, which would turn a BOM into a space.
        .replace(/[\p{Cf}\p{Cs}]/gu, "")
        .replace(/\s+/gu, " ")
        .replace(/\p{Cc}/gu, "")
        .normalize("NFC")
        // Again: removing a control character can leave two spaces together.
        .replace(/ {2,}/g, " ")
        .trim();
    // Fillers and bare combining marks would show as a blank name.
    if (!/[^\s\p{M}\p{Default_Ignorable_Code_Point}\u2800]/u.test(name))
        return null;
    return [...name].length <= PARTNER_NAME_MAX ? name : null;
}

/** Callers check the name first to answer with their own error; this keeps an
 *  unchecked one out of the table. */
function storedPartnerName(raw: string): string {
    const name = cleanPartnerName(raw);
    if (name === null) throw new Error("Invalid partner name");
    return name;
}

// Never cached: a disconnect has to take effect on the very next call.
export async function getPartner(userId: string): Promise<Partner | null> {
    const { data, error } = await getSupabase()
        .from("partner_links")
        .select("partner_id, partner_name, created_at, seen_at")
        .eq("user_id", userId)
        .maybeSingle();
    if (error) throw new Error(`Failed to get partner: ${error.message}`);
    if (!data) return null;
    return {
        partnerId: String(data.partner_id),
        name: String(data.partner_name),
        since: String(data.created_at),
        seen: data.seen_at != null,
    };
}

/** The user's live invite. The token itself cannot be read back. */
export async function getPartnerInvite(
    userId: string,
): Promise<{ expiresAt: string } | null> {
    const { data, error } = await getSupabase()
        .from("partner_invites")
        .select("expires_at")
        .eq("inviter_id", userId)
        .gt("expires_at", new Date().toISOString())
        .maybeSingle();
    if (error)
        throw new Error(`Failed to get partner invite: ${error.message}`);
    return data ? { expiresAt: String(data.expires_at) } : null;
}

/** Creates the user's invite, replacing any earlier one. The raw token is only
 *  ever in this return value. Throws AlreadyPairedError for a user with a
 *  partner; the rpc decides that under the lock an accept takes, so nobody
 *  ends up with both. */
export async function createPartnerInvite(
    userId: string,
    inviterName: string,
): Promise<{ token: string; expiresAt: string }> {
    const name = storedPartnerName(inviterName);
    const token = newOpaqueToken();
    const expiresAt = new Date(
        Date.now() + PARTNER_INVITE_TTL_MS,
    ).toISOString();
    const { data, error } = await getSupabase().rpc("create_partner_invite", {
        p_user_id: userId,
        p_token_hash: hashSecret(token),
        p_name: name,
        p_expires_at: expiresAt,
    });
    if (error)
        throw new Error(`Failed to create partner invite: ${error.message}`);
    if (data === "already_paired") throw new AlreadyPairedError();
    if (data !== "ok")
        throw new Error("Failed to create partner invite: unexpected status");
    return { token, expiresAt };
}

export async function cancelPartnerInvite(userId: string): Promise<void> {
    const { error } = await getSupabase()
        .from("partner_invites")
        .delete()
        .eq("inviter_id", userId);
    if (error)
        throw new Error(`Failed to delete partner invite: ${error.message}`);
}

export type PartnerInvitePreview =
    | { status: "ok"; inviterName: string; expiresAt: string }
    | { status: "invalid" | "own" | "already_paired" };

/** What accepting the invite would do, without doing it. Expired, used and
 *  unknown tokens, and an inviter who has since paired, are all "invalid". */
export async function previewPartnerInvite(
    token: string,
    userId: string,
): Promise<PartnerInvitePreview> {
    const { data, error } = await getSupabase()
        .from("partner_invites")
        .select("inviter_id, inviter_name, expires_at")
        .eq("token_hash", hashSecret(token))
        .gt("expires_at", new Date().toISOString())
        .maybeSingle();
    if (error)
        throw new Error(`Failed to read partner invite: ${error.message}`);
    if (!data) return { status: "invalid" };
    const inviterId = String(data.inviter_id);
    if (inviterId === userId) return { status: "own" };
    if (await getPartner(userId)) return { status: "already_paired" };
    if (await getPartner(inviterId)) return { status: "invalid" };
    return {
        status: "ok",
        inviterName: String(data.inviter_name),
        expiresAt: String(data.expires_at),
    };
}

const ACCEPT_STATUSES = ["ok", "invalid", "own", "already_paired"] as const;
export type AcceptPartnerInviteStatus = (typeof ACCEPT_STATUSES)[number];

/** `name` is what the inviter will see this user called. */
export async function acceptPartnerInvite(
    token: string,
    userId: string,
    name: string,
): Promise<AcceptPartnerInviteStatus> {
    const { data, error } = await getSupabase().rpc("accept_partner_invite", {
        p_token_hash: hashSecret(token),
        p_user_id: userId,
        p_name: storedPartnerName(name),
    });
    if (error)
        throw new Error(`Failed to accept partner invite: ${error.message}`);
    const status = ACCEPT_STATUSES.find((s) => s === data);
    if (!status)
        throw new Error("Failed to accept partner invite: unexpected status");
    return status;
}

const CHANGE_STATUSES = ["ok", "none", "changed"] as const;
/** What a write naming one pairing did. "none": the user has no partner.
 *  "changed": they have one, from another pairing. Both wrote nothing. */
export type PartnerChangeStatus = (typeof CHANGE_STATUSES)[number];

function partnerChangeStatus(
    what: string,
    data: unknown,
    error: { code?: string; message: string } | null,
): PartnerChangeStatus {
    // Class 22: `since` is no timestamp, so it is no pairing's.
    if (error?.code?.startsWith("22")) return "changed";
    if (error) throw new Error(`Failed to ${what}: ${error.message}`);
    const status = CHANGE_STATUSES.find((s) => s === data);
    if (!status) throw new Error(`Failed to ${what}: unexpected status`);
    return status;
}

/** Changes what this user sees the partner called, if the pairing is still the
 *  one `since` (Partner.since, as read) names. */
export async function renamePartner(
    userId: string,
    name: string,
    since: string,
): Promise<PartnerChangeStatus> {
    const { data, error } = await getSupabase().rpc("rename_partner", {
        p_user_id: userId,
        p_since: since,
        p_name: storedPartnerName(name),
    });
    return partnerChangeStatus("rename partner", data, error);
}

export async function markPartnerSeen(userId: string): Promise<void> {
    const { error } = await getSupabase()
        .from("partner_links")
        .update({ seen_at: new Date().toISOString() })
        .eq("user_id", userId)
        .is("seen_at", null);
    if (error) throw new Error(`Failed to mark partner seen: ${error.message}`);
}

/** Ends the pairing for both, if it is still the one `since` (Partner.since, as
 *  read) names; null ends whichever there is. Plans each added for the other
 *  stay, as the owner's own. */
export async function disconnectPartner(
    userId: string,
    since: string | null,
): Promise<PartnerChangeStatus> {
    const { data, error } = await getSupabase().rpc("disconnect_partner", {
        p_user_id: userId,
        p_since: since,
    });
    return partnerChangeStatus("disconnect partner", data, error);
}

export interface PartnerTimezone {
    /** Not something this user may see. */
    tz: string;
    /** False when the partner never saved one, and `tz` is the "UTC" used
     *  instead. That much this user may be told. */
    saved: boolean;
}

async function timezoneOf(partnerId: string): Promise<PartnerTimezone> {
    const tz = timezoneFromProfile(await getProfile(partnerId));
    return { tz: tz ?? "UTC", saved: tz !== null };
}

/** The partner's timezone, which a planned_for given as a wall-clock time is
 *  resolved in. Null without a partner. */
export async function getPartnerTimezone(
    userId: string,
): Promise<PartnerTimezone | null> {
    const partner = await getPartner(userId);
    return partner ? timezoneOf(partner.partnerId) : null;
}

/** Built field by field, never by spreading, so a column added to
 *  planned_meals or its items later is not shared by accident. */
function partnerPlannedMeal(
    planned: PlannedMeal,
    items: MealItemValues[],
    userId: string,
): PartnerPlannedMeal {
    return {
        ...sharedNutrients(planned),
        id: planned.id,
        planned_for: planned.planned_for,
        meal_type: planned.meal_type,
        description: planned.description,
        items: items.map((item) => ({
            ...sharedNutrients(item),
            position: item.position,
            name: item.name,
            amount: item.amount,
            unit: item.unit,
            calories: item.calories,
            protein_g: item.protein_g,
            carbs_g: item.carbs_g,
            fat_g: item.fat_g,
        })),
        added_by_me: planned.planned_by === userId,
    };
}

function sharedNutrients(row: NutrientValues): NutrientValues {
    const out = {} as NutrientValues;
    for (const key of NUTRIENT_KEYS) out[key] = row[key] ?? null;
    return out;
}

/** The goals a partner may see, by default and by weekday. */
export const SHARED_GOAL_COLUMNS = [
    "daily_calories",
    "daily_protein_g",
    "daily_carbs_g",
    "daily_fat_g",
] as const;

const PARTNER_GOAL_COLUMNS = ["weekday_goals", ...SHARED_GOAL_COLUMNS].join(
    ", ",
);

/** weekday_goals is one JSON column holding every goal a weekday overrides, so
 *  the ones that are not shared (alcohol, sodium…) are dropped here. */
function sharedWeekdayGoals(stored: WeekdayGoals | null): WeekdayGoals | null {
    const out: WeekdayGoals = {};
    for (const [day, goals] of Object.entries(stored ?? {}))
        for (const c of SHARED_GOAL_COLUMNS)
            if (goals[c] !== undefined) (out[day] ??= {})[c] = goals[c];
    return Object.keys(out).length ? out : null;
}

async function getPartnerGoals(
    partnerId: string,
): Promise<PartnerGoals | null> {
    const { data, error } = await getSupabase()
        .from("nutrition_goals")
        .select(PARTNER_GOAL_COLUMNS)
        .eq("user_id", partnerId)
        .maybeSingle();
    if (error) throw new Error(`Failed to get partner goals: ${error.message}`);
    if (!data) return null;
    const row = data as unknown as PartnerGoals;
    return {
        daily_calories: row.daily_calories ?? null,
        weekday_goals: sharedWeekdayGoals(row.weekday_goals ?? null),
        daily_protein_g: row.daily_protein_g ?? null,
        daily_carbs_g: row.daily_carbs_g ?? null,
        daily_fat_g: row.daily_fat_g ?? null,
    };
}

/**
 * The partner's planned meals from `start` to `end` (YYYY-MM-DD, both days
 * included, in the partner's timezone) and the goals they share. Null without
 * a partner. The only read of a partner's data: it looks the pairing up itself
 * and again once the reads are done, so a disconnect landing in between
 * returns nothing.
 */
export async function getPartnerMealPlan(
    userId: string,
    start: string,
    end: string,
): Promise<PartnerMealPlan | null> {
    const partner = await getPartner(userId);
    if (!partner) return null;
    const { tz, saved } = await timezoneOf(partner.partnerId);
    const [planned, goals] = await Promise.all([
        getPlannedMealsInRange(partner.partnerId, start, end, tz),
        getPartnerGoals(partner.partnerId),
    ]);
    const still = await getPartner(userId);
    if (still?.partnerId !== partner.partnerId) return null;
    return {
        partner,
        tz,
        tz_saved: saved,
        planned: planned.map((p) => partnerPlannedMeal(p, p.items, userId)),
        goals,
    };
}

export interface PlannedMealDraft {
    meal: PlannedMealInput;
    items: MealItemValues[];
}

/**
 * Plans a meal for the partner and, when `own` is given, for the user too, in
 * one transaction: both or neither. Notes and a saved-meal link on the
 * partner's draft are dropped. `partnerId` is who the draft was prepared for:
 * throws NoPartnerError when the user is no longer paired with them, even if
 * they have paired with someone else since. Also throws PlannedMealLimitError
 * (the user's own plan is full) and PartnerPlannedMealLimitError.
 */
export async function createPartnerPlannedMeals(
    userId: string,
    partnerId: string,
    drafts: { own: PlannedMealDraft | null; partner: PlannedMealDraft },
): Promise<{ own: PlannedMealWithItems | null; partner: PartnerPlannedMeal }> {
    const { own, partner } = drafts;
    const { data, error } = await getSupabase().rpc(
        "insert_partner_planned_meals",
        {
            p_user_id: userId,
            p_partner_id: partnerId,
            p_own: own ? plannedMealRpcPayload(own.meal) : null,
            p_own_items: own ? own.items.map(itemPayload) : null,
            p_partner: {
                ...plannedMealRpcPayload(partner.meal),
                notes: null,
                saved_meal_id: null,
            },
            p_partner_items: partner.items.map(itemPayload),
        },
    );
    if (error) {
        if (error.code === "P0001" && error.message === "no_partner")
            throw new NoPartnerError();
        if (
            error.code === "P0001" &&
            error.message === "partner_planned_meal_limit"
        )
            throw new PartnerPlannedMealLimitError();
        if (isPlannedMealLimitError(error)) throw new PlannedMealLimitError();
        throw new Error(`Failed to plan partner meal: ${error.message}`);
    }
    const rows = data as {
        own: Record<string, unknown> | null;
        partner: Record<string, unknown>;
    };
    return {
        own:
            own && rows.own
                ? { ...plannedMealFromRow(rows.own), items: own.items }
                : null,
        partner: partnerPlannedMeal(
            plannedMealFromRow(rows.partner),
            partner.items,
            userId,
        ),
    };
}

/** Deletes a plan this user put on their current partner's plan. Null when
 *  there is none with that id: confirmed, deleted, or not added by them. The
 *  returned plan carries no ingredients. */
export async function deletePartnerPlannedMeal(
    userId: string,
    id: string,
): Promise<PartnerPlannedMeal | null> {
    if (!isUuid(id)) return null;
    const { data, error } = await getSupabase().rpc(
        "delete_partner_planned_meal",
        { p_user_id: userId, p_planned_id: id },
    );
    if (error)
        throw new Error(
            `Failed to delete partner planned meal: ${error.message}`,
        );
    if (!data) return null;
    return partnerPlannedMeal(
        plannedMealFromRow(data as Record<string, unknown>),
        [],
        userId,
    );
}

/** The hourly sweep (src/oauth-cleanup.ts). */
export async function deleteExpiredPartnerInvites(
    nowIso: string,
): Promise<number> {
    const { count, error } = await getSupabase()
        .from("partner_invites")
        .delete({ count: "exact" })
        .lt("expires_at", nowIso);
    if (error)
        throw new Error(
            `Failed to delete expired partner_invites: ${error.message}`,
        );
    return count ?? 0;
}
