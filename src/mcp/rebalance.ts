import { createHash } from "node:crypto";
import { z } from "zod";
import { activityByDate, countedActivity } from "../activity.js";
import { ToolError, errorLogText, newErrorRef } from "../errors.js";
import {
    applyWeekday,
    goalSetResolver,
    goalsWithAdjustment,
    withCurrentGoals,
} from "../goals-history.js";
import {
    dayCapacity,
    distributable,
    MAX_REDUCTION,
    MIN_EXCESS,
    splitRebalance,
    type RebalanceRow,
    type RebalanceState,
} from "../rebalance.js";
import {
    getRebalanceInputs,
    type RebalanceInputs,
    getUserTimezone,
    saveCalorieRebalance,
    type NutritionGoals,
} from "../supabase.js";
import {
    todayInTz,
    shiftLocalDate,
    dateInTz,
    zonedDayStartUtc,
    zonedNextDayStartUtc,
} from "../tz.js";
import { REBALANCE_META_KEY } from "../widgets.js";
import { MAX_CALORIES } from "./constants.js";

const guard = {
    date: z.iso.date(),
    revision: z.uuid(),
    confirmed: z.literal(true),
};
export const REBALANCE_ACTION = z
    .discriminatedUnion("action", [
        z.strictObject({
            action: z.literal("enable"),
            confirmed: z.literal(true),
            floor_kcal: z.number().int().positive().max(MAX_CALORIES),
            cap_kcal: z.number().int().positive().max(MAX_REDUCTION),
            week_start: z.number().int().min(1).max(7).optional(),
        }),
        z.strictObject({ action: z.literal("disable"), ...guard }),
        z.strictObject({ action: z.literal("dismiss"), ...guard }),
        z.strictObject({ action: z.literal("undo"), ...guard }),
        z.strictObject({
            action: z.literal("apply"),
            ...guard,
            fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
            entries_complete: z.literal(true),
            reductions: z.record(
                z.iso.date(),
                z.number().int().positive().max(MAX_REDUCTION),
            ),
        }),
    ])
    .describe(
        "One standalone operation that the user has explicitly confirmed. Enable requires the user's own minimum daily goal and maximum reduction in kcal, with an optional ISO weekday to start the week. Apply replaces future adjustments with the exact reductions confirmed for each date after checking the included days. Apply requires the exact preview fingerprint and a total reduction of at least 100 kcal across all dates. Dismiss hides today's offer and leaves any confirmed plan intact. Apply, dismiss, undo and disable use today's local date and current revision. Undo and disable clear future adjustments only.",
    );

type Action = z.infer<typeof REBALANCE_ACTION>;
// Named, because the texts carry words ("limits", "date") that the wording
// rules in src/analytics.ts would count as rate limits or bad dates.
const refusal = (message: string, logText?: string) =>
    new ToolError(message, { category: "calorie_plan_refused", logText });
const changed = () =>
    refusal(
        "The day or records changed. A fresh daily summary has the current values.",
    );
const noGoal = () =>
    refusal(
        "The weekly calorie plan works from a daily calorie goal, and none is set. Nothing was saved.",
    );

// PostgREST objects can arrive in a different key order after saving a plan.
// The input RPC orders rows by timestamp and id. Preserve that array order.
function fingerprint(value: unknown) {
    const json = JSON.stringify(value, (_, v) =>
        v && typeof v === "object" && !Array.isArray(v)
            ? Object.fromEntries(
                  Object.keys(v)
                      .sort()
                      .map((k) => [k, v[k]]),
              )
            : v,
    );
    return createHash("sha256").update(json).digest("hex");
}

// Read the whole local week to date, not just the result's top meals. Historical
// activity uses the same day totals and credit snapshots as the summary.
async function preview(
    userId: string,
    g: NutritionGoals,
    tz: string,
    date: string,
) {
    const state = g.rebalance,
        limits = state?.limits,
        revision = g.rebalance_version;
    if (!state || !limits || !revision || date !== todayInTz(tz)) return null;
    const offset =
        ((new Date(date + "T00:00:00Z").getUTCDay() || 7) -
            limits.week_start +
            7) %
        7;
    const start = shiftLocalDate(date, -offset);
    const snapshot = await getRebalanceInputs(
        userId,
        revision,
        date,
        tz,
        start,
    );
    if (!snapshot || snapshot.start !== start) return null;
    return project(g, tz, date, snapshot);
}

function loggedCalories(meals: RebalanceInputs["meals"], tz: string) {
    // Keep the displayed subtotal even when the day is incomplete. A
    // missing meal must not hide Undo for an already approved plan.
    const food = new Map<string, number>();
    const unknown = new Set<string>();
    for (const meal of meals) {
        const d = dateInTz(meal.logged_at, tz);
        if (meal.calories == null) unknown.add(d);
        food.set(d, (food.get(d) ?? 0) + (meal.calories ?? 0));
    }
    return { food, unknown };
}

// Missing earlier dates contribute neither a deficit nor a surplus.
function weekToDate(
    g: NutritionGoals,
    tz: string,
    date: string,
    snapshot: RebalanceInputs,
) {
    const { start, meals, activity, history } = snapshot;

    const day = goalsWithAdjustment(g, date, tz);
    const lookup = goalSetResolver(withCurrentGoals(history, g), tz);
    const byDay = activityByDate(countedActivity(activity, tz), tz);
    const { food, unknown } = loggedCalories(meals, tz);
    const entries = [];
    const skipped: string[] = [];
    let balance = 0,
        complete = true;
    const todayCredit = byDay.get(date)?.credited_kcal ?? 0;
    for (let d = start; d <= date; d = shiftLocalDate(d, 1)) {
        const previous = lookup(d);
        const goals =
            d === date ? g : previous?.assumed ? null : previous?.goals;
        const target = goals && applyWeekday(goals, d).daily_calories;
        const calories = food.get(d),
            credit = byDay.get(d)?.credited_kcal ?? 0;
        const known = !!target && calories != null && !unknown.has(d);
        if (known) balance += calories - target - credit;
        else if (d === date) complete = false;
        else skipped.push(d);
        entries.push([d, calories, target, credit, known]);
    }
    const intake = food.get(date) ?? 0;
    const difference = day.daily_calories
        ? intake - day.daily_calories - todayCredit
        : 0;
    return {
        entries,
        skipped,
        balance,
        complete,
        intake,
        difference,
        todayCredit,
        day,
    };
}

function remainingDates(
    g: NutritionGoals,
    tz: string,
    date: string,
    end: string,
    state: RebalanceState,
    limits: NonNullable<RebalanceState["limits"]>,
) {
    const rows: RebalanceRow[] = [];
    let saved = 0,
        invalid = false;
    for (let d = shiftLocalDate(date, 1); d <= end; d = shiftLocalDate(d, 1)) {
        const base = applyWeekday(g, d).daily_calories ?? 0;
        const cut = state.days[d];
        const cap = dayCapacity(base, limits);
        if (cut && (cut.tz !== tz || cut.base !== base || cut.reduction > cap))
            invalid = true;
        saved += cut?.reduction ?? 0;
        rows.push({ date: d, base, cap, saved: cut?.reduction ?? 0 });
    }
    return { rows, saved, invalid };
}

function capacity(
    eligible: boolean,
    invalid: boolean,
    complete: boolean,
    difference: number,
    balance: number,
    reserved: number,
    rows: RebalanceRow[],
) {
    const total =
        eligible && !invalid ? distributable(difference, balance, reserved) : 0;
    const room = rows.reduce((n, row) => n + row.cap, 0);
    const limit = Math.min(total, room);
    const available = limit >= MIN_EXCESS ? limit : 0;
    const reason = ():
        "changed" | "end" | "incomplete" | "floor" | "covered" | null => {
        if (invalid) return "changed";
        if (!rows.length) return "end";
        if (!complete) return "incomplete";
        if (!room) return "floor";
        if (!available) return "covered";
        return null;
    };
    return { total, available, reason: reason() };
}

function project(
    g: NutritionGoals,
    tz: string,
    date: string,
    snapshot: RebalanceInputs,
) {
    const state = g.rebalance,
        limits = state?.limits,
        revision = g.rebalance_version;
    if (!state || !limits || !revision) return null;
    const { start } = snapshot,
        end = shiftLocalDate(start, 6);
    const {
        entries,
        skipped,
        balance,
        complete,
        intake,
        difference,
        todayCredit,
        day,
    } = weekToDate(g, tz, date, snapshot);
    const future = remainingDates(g, tz, date, end, state, limits);
    const { rows, saved } = future;
    const invalid = future.invalid || !day.daily_calories;
    const review = state.review;
    const eligible =
        complete && difference >= MIN_EXCESS && state.dismissed !== date;
    // Even if a new offer is unavailable, approved dates must retain Undo.
    if (!saved && !eligible) return null;
    const inputs = fingerprint(entries);
    const stale =
        !!saved &&
        (invalid ||
            !review ||
            review.inputs !==
                fingerprint(
                    entries.filter((e) => String(e[0]) <= review.origin),
                ));
    // On same-day edits keep only reservations brought in from earlier
    // dates. Including the current edit would allocate this excess twice.
    const reserved = review?.origin === date ? review.reserved : saved;
    const { total, available, reason } = capacity(
        eligible,
        invalid,
        complete,
        difference,
        balance,
        reserved,
        rows,
    );
    // A small weekly balance or limited headroom must not prompt a tiny plan.
    if (!saved && reason === "covered") return null;
    const offer = available > 0 && (!saved || stale || review?.origin !== date);
    const meta = {
        v: 1,
        validFrom: zonedDayStartUtc(date, tz).getTime(),
        expiresAt: zonedNextDayStartUtc(date, tz).getTime(),
        offer,
        skipped,
        fingerprint: fingerprint({
            date,
            tz,
            start,
            end,
            revision,
            snapshot,
            state,
            entries,
            rows,
            complete,
            skipped,
            goal: day.daily_calories,
            difference,
            balance,
            reserved,
            total,
            available,
        }),
        date,
        start,
        end,
        revision,
        rows,
        saved,
        stale,
        total,
        available,
        limits,
        reason,
        difference,
        credit: todayCredit,
        goal: day.daily_calories ?? 0,
        intake,
    } as const;
    return { meta, inputs, reserved, snapshot };
}

export async function rebalanceSummary(
    userId: string,
    goals: NutritionGoals | null,
    tz: string,
    date: string,
    canWrite: boolean,
    intake: number,
    credit: number,
) {
    const empty = { text: "", meta: {} };
    if (!goals?.rebalance?.limits || !canWrite) return empty;
    // Enrichment is optional on a read. Writes call preview directly and fail closed.
    let result;
    try {
        result = await preview(userId, goals, tz, date);
    } catch (err: unknown) {
        console.warn(
            `[calorie-rebalance] preview unavailable ref=${newErrorRef()}: ${JSON.stringify(errorLogText(err))}`,
        );
        return empty;
    }
    if (!result) return empty;
    const m = result.meta;
    // Different snapshots across the two reads must not offer a stale plan.
    if (m.intake !== intake || m.credit !== credit) return empty;
    return { text: "\n\n" + planText(m), meta: { [REBALANCE_META_KEY]: m } };
}

type PlanMeta = NonNullable<ReturnType<typeof project>>["meta"];

function suggestion(m: PlanMeta) {
    if (!m.offer) return "";
    const suggested = splitRebalance(
        m.available,
        m.rows.map((r) => r.cap),
    );
    return m.rows
        .map(
            (r, i) =>
                `${r.date}: ${r.base} -> ${r.base - suggested[i]!} kcal (-${suggested[i]})`,
        )
        .filter((_, i) => suggested[i])
        .join(", ");
}
function planText(m: PlanMeta) {
    const { date } = m;
    const options = suggestion(m);
    const saved = m.rows
        .filter((r) => r.saved)
        .map((r) => `${r.date} -${r.saved}`)
        .join(", ");
    const reasons = {
        end: "There are no more dates in this week.",
        incomplete: "Some meal or goal records are missing.",
        covered: "No additional adjustment is available today.",
        floor: "Remaining goals are already at or below the personal minimum.",
        changed:
            "Adjustments with a different base goal or time zone are suspended.",
    };
    const text = [
        "Optional weekly calorie plan. Keeping current goals is fine.",
        m.goal
            ? `${m.intake} kcal logged. Today's goal ${m.goal} + ${m.credit} activity credit = ${m.goal + m.credit} kcal. ${Math.abs(m.difference)} kcal ${m.difference > 0 ? "above" : "remaining"} after credit.`
            : "No calorie goal is set for today.",
        m.skipped.length
            ? `Excluded from this week's balance (incomplete records): ${m.skipped.join(", ")}.`
            : "",
        saved
            ? `Approved future reductions (kcal): ${saved}.${m.stale ? " Records changed. Review available." : ""} Undo removes future adjustments only.`
            : "",
        options
            ? `A preview replacing future adjustments, subject to checking meals and activity on the included days from ${m.start} to ${date}: ${options}. Minimum ${m.limits.floor_kcal} kcal, maximum daily reduction ${m.limits.cap_kcal} kcal.`
            : m.reason
              ? `No distribution available. ${reasons[m.reason]}`
              : "",
        m.offer && m.total > m.available
            ? `${m.total - m.available} kcal unassigned.`
            : "",
        "Nothing carries over.",
        `set_nutrition_goals rebalance date ${date}, revision ${m.revision}.`,
        m.available
            ? `Fingerprint for explicit edits or confirmation: ${m.fingerprint}.`
            : "",
        m.offer || !m.saved
            ? "Keep goals (dismiss) hides this offer for today and preserves any approved adjustments."
            : "",
    ]
        .filter(Boolean)
        .join(" ");
    return text;
}

/** The recurring goals are listed separately. Match the same date and base
 * as get_goal_progress, including a reduction already in effect today. */
function activeReductions(g: NutritionGoals, date: string, tz: string) {
    const lines = [];
    for (const [d, entry] of Object.entries(g.rebalance?.days ?? {}).sort(
        ([a], [b]) => a.localeCompare(b),
    )) {
        if (d < date) continue;
        const base = applyWeekday(g, d).daily_calories;
        const goal = goalsWithAdjustment(g, d, tz).daily_calories;
        if (base !== goal)
            lines.push(`${d}: ${base} -> ${goal} kcal (-${entry.reduction})`);
    }
    return lines.length
        ? `Active dated goals before activity credit: ${lines.join(", ")}.`
        : "";
}

export function formatRebalanceGoals(g: NutritionGoals, tz: string) {
    const limits = g.rebalance?.limits;
    const lines = [];
    if (limits)
        lines.push(
            `Optional weekly previews enabled. Minimum ${limits.floor_kcal} kcal, maximum daily reduction ${limits.cap_kcal} kcal, week starts on ISO day ${limits.week_start}. Revision ${g.rebalance_version}.`,
        );
    const active = activeReductions(g, todayInTz(tz), tz);
    if (active) lines.push(active);
    return lines.length ? "\n" + lines.join("\n") : "";
}

function enable(
    current: NutritionGoals,
    state: RebalanceState,
    action: Extract<Action, { action: "enable" }>,
    future: string[],
) {
    const {
        floor_kcal,
        cap_kcal,
        week_start = state.limits?.week_start ?? state.disabledWeekStart ?? 1,
    } = action;
    if (!current.daily_calories) throw noGoal();
    if (floor_kcal > current.daily_calories)
        throw refusal(
            "The personal minimum must be at or below the default daily calorie goal.",
        );
    if (future.length)
        throw refusal(
            "A plan is active. Its limits cannot change until it ends or is undone.",
        );
    state.limits = { floor_kcal, cap_kcal, week_start };
    delete state.disabledWeekStart;
    return `Weekly previews enabled. Minimum ${floor_kcal} kcal, maximum daily adjustment ${cap_kcal} kcal, week starts on ISO day ${week_start}. No plan applied.`;
}

function applyPlan(
    state: RebalanceState,
    action: Extract<Action, { action: "apply" }>,
    future: string[],
    result: NonNullable<ReturnType<typeof project>>,
    tz: string,
) {
    const date = action.date;
    const { rows, available } = result.meta;
    const cuts = Object.entries(action.reductions);
    const total = cuts.reduce((sum, [, value]) => sum + value, 0);
    if (
        total < MIN_EXCESS ||
        total > available ||
        cuts.some(([d, k]) => k > (rows.find((r) => r.date === d)?.cap ?? 0))
    )
        throw refusal(
            "The plan must total at least 100 kcal and stay within the preview limits on eligible dates.",
        );
    for (const d of future) delete state.days[d];
    for (const [d, reduction] of cuts) {
        const base = rows.find((r) => r.date === d)!.base;
        state.days[d] = { base, reduction, tz };
    }
    state.review = {
        origin: date,
        reserved: result.reserved,
        inputs: result.inputs,
    };
    delete state.dismissed;
    return `Confirmed ${total} kcal in temporary reductions. Recurring goals unchanged.`;
}

function clearFuture(
    state: RebalanceState,
    future: string[],
    disable: boolean,
) {
    for (const d of future) delete state.days[d];
    delete state.review;
    if (disable) {
        state.disabledWeekStart = state.limits?.week_start;
        state.limits = null;
        return "Weekly previews disabled. Future adjustments removed.";
    }
    return "Future adjustments removed. Recurring goals unchanged.";
}

export async function writeRebalance(
    userId: string,
    current: NutritionGoals | null,
    action: Action,
) {
    if (!current) throw noGoal();
    // Every stored row has a revision, so a row without one means the column
    // does not exist yet.
    if (!current.rebalance_version)
        throw refusal(
            "The weekly calorie plan is not available on this server yet. Nothing was saved.",
            "weekly calorie plan unavailable: 20261226130000_calorie_rebalance.sql is not applied",
        );
    const revision = current.rebalance_version;
    const tz = await getUserTimezone(userId),
        date = todayInTz(tz);
    const state: RebalanceState = structuredClone(
        current.rebalance ?? { limits: null, days: {} },
    );
    const future = Object.keys(state.days).filter((d) => d > date);
    let message: string;
    let snapshot: RebalanceInputs | null = null;
    if (action.action === "enable") {
        message = enable(current, state, action, future);
    } else {
        if (
            !state.limits ||
            action.date !== date ||
            action.revision !== revision
        )
            throw changed();
        if (action.action === "apply") {
            const result = await preview(userId, current, tz, date);
            if (
                !result?.meta.available ||
                action.fingerprint !== result.meta.fingerprint
            )
                throw changed();
            snapshot = result.snapshot;
            message = applyPlan(state, action, future, result, tz);
        } else if (action.action === "dismiss") {
            state.dismissed = date;
            message = "Goals unchanged. Today's offer is hidden.";
        } else
            message = clearFuture(state, future, action.action === "disable");
    }
    const next = await saveCalorieRebalance(
        userId,
        revision,
        date,
        tz,
        state,
        snapshot,
    );
    // Edits in the same card need a token for the newly committed state.
    // A subsequent source change still invalidates it on the next Apply.
    const updated =
        snapshot &&
        project(
            { ...current, rebalance: state, rebalance_version: next },
            tz,
            date,
            snapshot,
        );
    const active = activeReductions({ ...current, rebalance: state }, date, tz);
    const context = [`${date}: ${message}`, active].filter(Boolean).join(" ");
    return {
        content: [{ type: "text" as const, text: context }],
        _meta: {
            [REBALANCE_META_KEY]: {
                v: 1,
                revision: next,
                ...(updated ? { fingerprint: updated.meta.fingerprint } : {}),
                action: action.action,
            },
        },
    };
}
