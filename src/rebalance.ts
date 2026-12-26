// One optional, owner-only overlay. A date holds the aggregate, never a new
// weekday default. Replacing the future part of a plan cannot stack two cuts.
export interface RebalanceLimits {
    floor_kcal: number;
    cap_kcal: number;
    week_start: number;
}
export interface RebalanceDay {
    base: number;
    reduction: number;
    tz: string;
}
export interface RebalanceState {
    limits: RebalanceLimits | null;
    days: Record<string, RebalanceDay>;
    dismissed?: string;
    disabledWeekStart?: number;
    review?: { origin: string; reserved: number; inputs: string };
}

export interface RebalanceRow {
    date: string;
    base: number;
    cap: number;
    saved: number;
}

// A product ceiling on the size of a single change, not a recommended intake.
// The floor and the (possibly smaller) cap both require explicit opt-in.
export const MAX_REDUCTION = 125;
// Compare the day's integer excess after credit, never the displayed percent.
export const MIN_EXCESS = 100;

export function dayCapacity(base: number, limits: RebalanceLimits): number {
    return Math.max(
        0,
        Math.min(MAX_REDUCTION, limits.cap_kcal, base - limits.floor_kcal),
    );
}

// Compare the unformatted integer totals, not the rounded percentage. The
// signed weekly balance uses recurring goals, so past reductions are already
// reflected in actual intake. Only unreserved surplus can fund a new offer.
export function distributable(
    difference: number,
    balance: number,
    reserved: number,
) {
    const available = Math.max(0, balance);

    const extra = Math.min(
        Math.max(0, difference),
        Math.max(0, available - reserved),
    );
    return Math.min(available, reserved + extra);
}

// Also inlined in nutrition-summary. Split integer kcal evenly, redistributing
// only among days with room. Stable local date order breaks ties.
export function splitRebalance(
    total: number,
    caps: readonly number[],
): number[] {
    const out = caps.map(() => 0);
    // At most 6 × MAX_REDUCTION iterations. One pass gives one kcal to
    // each uncapped day, including after an earlier date hits its floor.
    let left = total;
    while (left > 0) {
        const before = left;
        for (const [i, cap] of caps.entries()) {
            if (out[i]! >= cap) continue;
            out[i]!++;
            if (--left === 0) break;
        }
        if (left === before) break;
    }
    return out;
}
