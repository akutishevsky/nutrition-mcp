import { createHash } from "node:crypto";
import { z } from "zod";
import { activityByDate, countedActivity } from "../activity.js";
import { ToolError } from "../errors.js";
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
import { todayInTz, shiftLocalDate, dateInTz } from "../tz.js";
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
        "One standalone operation, only on explicit user confirmation. Enable requires the user's own minimum daily goal and maximum reduction in kcal, with an optional ISO weekday to start the week. Apply replaces future adjustments with the exact reductions confirmed for each date after checking the included days. Apply requires the exact preview fingerprint. Dismiss hides today's offer and leaves any confirmed plan intact. Apply, dismiss, undo and disable use today's local date and current revision. Undo and disable clear future adjustments only.",
    );

type Action = z.infer<typeof REBALANCE_ACTION>;
const changed = () =>
    new ToolError(
        "The day or records changed. A fresh daily summary has the current values. No changes made.",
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
    const { start, meals, activity, history } = snapshot;
    const end = shiftLocalDate(start, 6);
    const day = goalsWithAdjustment(g, date, tz);
    const lookup = goalSetResolver(withCurrentGoals(history, g), tz);
    const byDay = activityByDate(countedActivity(activity, tz), tz);
    // Keep the displayed subtotal even when the day is incomplete. A
    // missing meal must not hide Undo for an already approved plan.
    const food = new Map<string, number>();
    const unknown = new Set<string>();
    for (const meal of meals) {
        const d = dateInTz(meal.logged_at, tz);
        if (meal.calories == null) unknown.add(d);
        food.set(d, (food.get(d) ?? 0) + (meal.calories ?? 0));
    }
    const entries = [];
    const skipped: string[] = [];
    let balance = 0,
        complete = true;
    const todayCredit = byDay.get(date)?.credited_kcal ?? 0;
    for (let d = start; d <= date; d = shiftLocalDate(d, 1)) {
        const previous = d === date ? null : lookup(d);
        const goals =
            d === date
                ? g
                : previous && !previous.assumed
                  ? previous.goals
                  : null;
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
    const rows: RebalanceRow[] = [];
    let saved = 0,
        invalid = !day.daily_calories;
    for (let d = shiftLocalDate(date, 1); d <= end; d = shiftLocalDate(d, 1)) {
        const base = applyWeekday(g, d).daily_calories ?? 0;
        const cut = state.days[d];
        const cap = dayCapacity(base, limits);
        if (cut && (cut.tz !== tz || cut.base !== base || cut.reduction > cap))
            invalid = true;
        saved += cut?.reduction ?? 0;
        rows.push({ date: d, base, cap, saved: cut?.reduction ?? 0 });
    }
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
    const total =
        eligible && !invalid ? distributable(difference, balance, reserved) : 0;
    const available = Math.min(
        total,
        rows.reduce((n, row) => n + row.cap, 0),
    );
    const reason = invalid
        ? "changed"
        : !rows.length
          ? "end"
          : !complete
            ? "incomplete"
            : !total
              ? "covered"
              : !available
                ? "floor"
                : null;
    const meta = {
        v: 1,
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
    const result = await preview(userId, goals, tz, date);
    if (!result) return empty;
    const m = result.meta;
    // Different snapshots across the two reads must not offer a stale plan.
    if (m.intake !== intake || m.credit !== credit) return empty;
    const suggested = splitRebalance(
        m.available,
        m.rows.map((r) => r.cap),
    );
    const options = m.rows
        .map(
            (r, i) =>
                `${r.date}: ${r.base} -> ${r.base - suggested[i]!} kcal (-${suggested[i]})`,
        )
        .filter((_, i) => suggested[i])
        .join(", ");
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
            : `No distribution available. ${m.reason ? reasons[m.reason] : ""}`,
        m.total > m.available
            ? `${m.total - m.available} kcal unassigned.`
            : "",
        "Nothing carries over.",
        `set_nutrition_goals rebalance date ${date}, revision ${m.revision}.`,
        m.available ? `Apply fingerprint ${m.fingerprint}.` : "",
        !m.saved ? "Dismiss keeps goals and hides this offer for today." : "",
    ]
        .filter(Boolean)
        .join(" ");
    return { text: "\n\n" + text, meta: { [REBALANCE_META_KEY]: m } };
}

export async function writeRebalance(
    userId: string,
    current: NutritionGoals | null,
    action: Action,
) {
    if (!current?.rebalance_version)
        throw new ToolError(
            "An existing calorie goal and the calorie plan migration are required.",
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
        const { floor_kcal, cap_kcal, week_start = 1 } = action;
        if (!current.daily_calories || floor_kcal > current.daily_calories)
            throw new ToolError(
                "The personal minimum must be at or below the default daily calorie goal.",
            );
        if (future.length)
            throw new ToolError(
                "A plan is active. Its limits cannot change until it ends or is undone.",
            );
        state.limits = { floor_kcal, cap_kcal, week_start };
        message = `Weekly previews enabled. Minimum ${floor_kcal} kcal, maximum daily adjustment ${cap_kcal} kcal, week starts on ISO day ${week_start}. No plan applied.`;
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
            const { rows, available } = result.meta;
            const cuts = Object.entries(action.reductions);
            const total = cuts.reduce((sum, [, value]) => sum + value, 0);
            if (
                !total ||
                total > available ||
                cuts.some(
                    ([d, k]) => k > (rows.find((r) => r.date === d)?.cap ?? 0),
                )
            )
                throw new ToolError(
                    "Only eligible future dates and reductions within the preview limits are accepted.",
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
            message = `Confirmed ${total} kcal in temporary reductions. ${cuts.map(([d, k]) => d + ": -" + k + " kcal").join(", ")}. Recurring goals unchanged.`;
        } else if (action.action === "dismiss") {
            state.dismissed = date;
            message = "Goals unchanged. Today's offer is hidden.";
        } else {
            for (const d of future) delete state.days[d];
            delete state.review;
            if (action.action === "disable") state.limits = null;
            message =
                action.action === "disable"
                    ? "Weekly previews disabled. Future adjustments removed."
                    : "Future adjustments removed. Recurring goals unchanged.";
        }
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
    return {
        content: [{ type: "text" as const, text: message }],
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
