/**
 * Sleep: one entry per wake-up date (issue #314). Pure — no Supabase, no Hono,
 * never imports mcp.ts. The rows come from `sleep_log`
 * (supabase/migrations/20261221120000_sleep_log.sql) through supabase.ts.
 *
 * Two rules are load-bearing:
 *
 * - `sleep_date` is a plain calendar date, the local day the user woke up on
 *   when the entry was written. A later timezone change never moves a night;
 *   only the bed and wake clock times are rendered in the current zone.
 * - Text built here reports what was recorded. It never says whether a night
 *   was good or bad, and never links sleep to food.
 */

import {
    dateInTz,
    formatLocalDateTime,
    shiftLocalDate,
    zonedNextDayStartUtc,
} from "./tz.js";

/** Smallest and largest time asleep a single entry may carry, in minutes. */
export const ASLEEP_MINUTES_MIN = 1;
export const ASLEEP_MINUTES_MAX = 1440;

/** Longest bed-to-wake span, in minutes. */
const SPAN_MAX_MINUTES = 24 * 60;

/** Clock skew allowed past now, as resolveWriteLoggedAt allows. */
const FUTURE_TOLERANCE_MS = 5 * 60_000;

export interface SleepEntry {
    id: string;
    user_id: string;
    /** Local date the user woke up on, YYYY-MM-DD. */
    sleep_date: string;
    asleep_minutes: number;
    bed_time: string | null;
    wake_time: string | null;
    notes: string | null;
    created_at: string;
}

export interface SleepInput {
    sleep_date: string;
    asleep_minutes: number;
    bed_time?: string;
    wake_time?: string;
    notes?: string;
}

/** Caller-facing message for a bad asleep_minutes, or null when valid. Thrown
 *  by the handler, like activeKcalError. */
export function asleepMinutesError(minutes: number): string | null {
    if (!Number.isInteger(minutes)) {
        return `asleep_minutes must be a whole number of minutes, got ${minutes}.`;
    }
    if (minutes < ASLEEP_MINUTES_MIN || minutes > ASLEEP_MINUTES_MAX) {
        return `asleep_minutes must be between ${ASLEEP_MINUTES_MIN} and ${ASLEEP_MINUTES_MAX} (got ${minutes}).`;
    }
    return null;
}

/** The wake-up date an entry goes to: the given date, else wake_time's local
 *  date, else today. */
export function resolveSleepDate(
    date: string | undefined,
    wakeIso: string | undefined,
    tz: string,
    today: string,
): string {
    if (date !== undefined) return date;
    return wakeIso !== undefined ? dateInTz(wakeIso, tz) : today;
}

/** Why a wake time does not fit its wake-up date, or null. `latest` is the
 *  last instant that does not count as the future. */
function wakeTimeError(
    wakeTime: string,
    sleepDate: string,
    tz: string,
    latest: number,
): string | null {
    const wakeDate = dateInTz(wakeTime, tz);
    if (wakeDate !== sleepDate) {
        return `Invalid sleep entry: wake_time falls on ${wakeDate} in ${tz}, but date is ${sleepDate}. The date is the one the user woke up on.`;
    }
    if (Date.parse(wakeTime) > latest) {
        return "Invalid sleep entry: wake_time is in the future.";
    }
    return null;
}

/** Why a bed time given without a wake time cannot hold the time asleep, or
 *  null. */
function bedTimeAloneError(
    bedTime: string,
    sleepDate: string,
    asleepMinutes: number,
    tz: string,
    latest: number,
): string | null {
    const bedDate = dateInTz(bedTime, tz);
    if (bedDate > sleepDate || bedDate < shiftLocalDate(sleepDate, -1)) {
        return `Invalid sleep entry: bed_time falls on ${bedDate} in ${tz}, and for a wake-up date of ${sleepDate} it is on that date or the day before.`;
    }
    const earliestWake = Date.parse(bedTime) + asleepMinutes * 60_000;
    if (earliestWake > latest) {
        return `Invalid sleep entry: ${formatDuration(asleepMinutes)} asleep has not passed since bed_time.`;
    }
    if (earliestWake > zonedNextDayStartUtc(sleepDate, tz).getTime()) {
        return `Invalid sleep entry: ${formatDuration(asleepMinutes)} asleep from bed_time runs past the end of ${sleepDate}, the wake-up date.`;
    }
    return null;
}

/** Why the span between both times cannot hold the time asleep, or null. */
function bedToWakeError(
    bedTime: string,
    wakeTime: string,
    asleepMinutes: number,
): string | null {
    const span = (Date.parse(wakeTime) - Date.parse(bedTime)) / 60_000;
    if (span <= 0) {
        return "Invalid sleep entry: wake_time is not after bed_time.";
    }
    if (span > SPAN_MAX_MINUTES) {
        return `Invalid sleep entry: bed_time to wake_time is ${formatDuration(span)}, and one entry covers at most 24 h.`;
    }
    // Two clock times rounded to the minute can understate the span by up to
    // one minute.
    if (asleepMinutes > span + 1) {
        return `Invalid sleep entry: ${formatDuration(asleepMinutes)} asleep is longer than the ${formatDuration(span)} between bed_time and wake_time.`;
    }
    return null;
}

/**
 * Why a night cannot be stored, or null when it can. `input.sleep_date` is a
 * real calendar date (assertCalendarDate) and the two times are ISO instants.
 * The bed-to-wake span is measured between the instants, so a night with a
 * clock change counts its real length. Nothing may lie past `nowMs`: a
 * repeated hour re-read by widestReading never went through the write-time
 * check, and a bed time alone still has to leave room for the time asleep.
 */
export function sleepEntryError(
    input: SleepInput,
    tz: string,
    nowMs: number,
): string | null {
    const { sleep_date, asleep_minutes, bed_time, wake_time } = input;
    const today = dateInTz(new Date(nowMs), tz);
    const latest = nowMs + FUTURE_TOLERANCE_MS;
    if (sleep_date > today) {
        return `Invalid sleep entry: ${sleep_date} is in the future (today is ${today} in ${tz}). The date is the one the user woke up on.`;
    }
    if (wake_time !== undefined) {
        const error = wakeTimeError(wake_time, sleep_date, tz, latest);
        if (error !== null) return error;
    }
    if (bed_time === undefined) return null;
    return wake_time === undefined
        ? bedTimeAloneError(bed_time, sleep_date, asleep_minutes, tz, latest)
        : bedToWakeError(bed_time, wake_time, asleep_minutes);
}

/** Every instant near `iso` that reads as the same local clock time: one, or two
 *  when the clocks went back over it. Earliest first. Both 60 and 30 minute
 *  changes exist (Lord Howe). */
function sameClockInstants(iso: string, tz: string): string[] {
    const at = Date.parse(iso);
    const wall = formatLocalDateTime(iso, tz).slice(0, 16);
    return [-60, -30, 0, 30, 60]
        .map((min) => new Date(at + min * 60_000).toISOString())
        .filter((c) => formatLocalDateTime(c, tz).slice(0, 16) === wall);
}

/**
 * The same night with a clock time that occurs twice (the clocks went back over
 * it) read as the earlier bed time and the later wake time. For a night refused
 * on its first reading; times given with a UTC offset are exact and stay put.
 */
export function widestReading(
    input: SleepInput,
    tz: string,
    local: { bed: boolean; wake: boolean },
): SleepInput {
    const { bed_time, wake_time } = input;
    return {
        ...input,
        bed_time:
            bed_time !== undefined && local.bed
                ? sameClockInstants(bed_time, tz)[0]
                : bed_time,
        wake_time:
            wake_time !== undefined && local.wake
                ? sameClockInstants(wake_time, tz).at(-1)
                : wake_time,
    };
}

/** Minutes as "7 h 25 min", "8 h" or "45 min". */
export function formatDuration(minutes: number): string {
    const total = Math.round(minutes);
    const h = Math.floor(total / 60);
    const m = total % 60;
    if (h === 0) return `${m} min`;
    return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

const sameInstant = (a: string | null, b: string | undefined): boolean =>
    a === null || b === undefined
        ? a === null && b === undefined
        : Date.parse(a) === Date.parse(b);

/** True when the stored row holds exactly what `input` carries. Postgres hands
 *  a timestamptz back in its own spelling, so times compare as instants. */
export function isSameSleep(entry: SleepEntry, input: SleepInput): boolean {
    return (
        entry.asleep_minutes === input.asleep_minutes &&
        sameInstant(entry.bed_time, input.bed_time) &&
        sameInstant(entry.wake_time, input.wake_time) &&
        entry.notes === (input.notes ?? null)
    );
}

/** A clock time beside its night: HH:MM on the wake-up date itself, with the
 *  date on any other day (the evening before, usually). */
function clockOf(iso: string, sleepDate: string, tz: string): string {
    const local = formatLocalDateTime(iso, tz);
    return local.startsWith(sleepDate)
        ? local.slice(11, 16)
        : local.slice(0, 16);
}

/** What one entry holds, without its date and id. Always a single line. */
export function sleepDetails(entry: SleepEntry, tz: string): string {
    const { sleep_date, bed_time, wake_time } = entry;
    const parts = [`${formatDuration(entry.asleep_minutes)} asleep`];
    if (bed_time) parts.push(`bed ${clockOf(bed_time, sleep_date, tz)}`);
    if (wake_time) parts.push(`wake ${clockOf(wake_time, sleep_date, tz)}`);
    const notes = entry.notes?.replace(/\s+/g, " ").trim();
    return `${parts.join(", ")}${notes ? ` (${notes})` : ""}`;
}

/**
 * The get_sleep listing: one line per night, oldest first, as many whole nights
 * as fit `maxChars` (the first always shown). `nightsInRange` is null for a
 * single date, which has no average. The average covers every entry, listed or
 * cut, and only the nights that have one.
 */
export function sleepListing(opts: {
    entries: readonly SleepEntry[];
    tz: string;
    endDate: string;
    nightsInRange: number | null;
    maxChars: number;
}): string {
    const { entries, tz, endDate, nightsInRange, maxChars } = opts;
    const header = entries.some((e) => e.bed_time || e.wake_time)
        ? `Times are local (${tz}).\n\n`
        : "";

    let average = "";
    if (nightsInRange !== null) {
        const total = entries.reduce((sum, e) => sum + e.asleep_minutes, 0);
        average = `\n\nAverage: ${formatDuration(total / entries.length)} asleep, over the nights logged (${entries.length} of ${nightsInRange} nights logged).`;
    }

    const lines: string[] = [];
    let length = header.length + average.length;
    for (const e of entries) {
        const line = `- ${e.sleep_date}: ${sleepDetails(e, tz)} [id: ${e.id}]`;
        if (lines.length > 0 && length + 1 + line.length > maxChars) break;
        lines.push(line);
        length += 1 + line.length;
    }
    const lastShown = entries[lines.length - 1]!.sleep_date;
    const notice =
        lines.length < entries.length
            ? `\n\n(Listing stops after ${lastShown} to keep the response short; get_sleep with start_date ${shiftLocalDate(lastShown, 1)} and end_date ${endDate} returns the rest.${average ? " The average covers the whole range." : ""})`
            : "";
    return `${header}${lines.join("\n")}${average}${notice}`;
}
