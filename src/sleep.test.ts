import {
    afterAll,
    beforeAll,
    beforeEach,
    describe,
    expect,
    spyOn,
    test,
} from "bun:test";
import {
    asleepMinutesError,
    formatDuration,
    isSameSleep,
    resolveSleepDate,
    sleepDetails,
    sleepEntryError,
    sleepListing,
    type SleepEntry,
    type SleepInput,
} from "./sleep.js";
import {
    deleteAllUserData,
    deleteSleep,
    getAllSleep,
    getSleepInRange,
    insertSleep,
} from "./supabase.js";
import { shiftLocalDate } from "./tz.js";

const KYIV = "Europe/Kyiv";
const TODAY = "2026-12-20";
const NOW = Date.parse("2026-12-20T20:00:00Z");

function entry(over: Partial<SleepEntry> = {}): SleepEntry {
    return {
        id: "00000000-0000-4000-8000-0000000000e1",
        user_id: "u1",
        sleep_date: TODAY,
        asleep_minutes: 445,
        bed_time: null,
        wake_time: null,
        notes: null,
        created_at: "2026-12-20T06:00:00+00:00",
        ...over,
    };
}

const night = (over: Partial<SleepInput> = {}): SleepInput => ({
    sleep_date: TODAY,
    asleep_minutes: 420,
    ...over,
});

describe("asleepMinutesError", () => {
    test.each([1, 445, 1440])("accepts %p", (n) => {
        expect(asleepMinutesError(n)).toBeNull();
    });

    test.each([0, -5, 1441, 7.5])("refuses %p", (n) => {
        expect(asleepMinutesError(n)).toContain("asleep_minutes must be");
    });
});

test("formatDuration reads as hours and minutes", () => {
    expect(formatDuration(445)).toBe("7 h 25 min");
    expect(formatDuration(480)).toBe("8 h");
    expect(formatDuration(45)).toBe("45 min");
    // Rounded before splitting, so never "7 h 60 min".
    expect(formatDuration(479.6)).toBe("8 h");
});

describe("resolveSleepDate", () => {
    const wake = "2026-12-18T23:30:00.000Z"; // 01:30 on the 19th in Kyiv

    test("an explicit date wins, then wake_time's local date, then today", () => {
        expect(resolveSleepDate("2026-12-01", wake, KYIV, TODAY)).toBe(
            "2026-12-01",
        );
        expect(resolveSleepDate(undefined, wake, KYIV, TODAY)).toBe(
            "2026-12-19",
        );
        expect(resolveSleepDate(undefined, undefined, KYIV, TODAY)).toBe(TODAY);
    });
});

describe("sleepEntryError", () => {
    const check = (input: SleepInput, tz = "UTC") =>
        sleepEntryError(input, tz, NOW);

    test("a bed time alone leaves room for the time asleep", () => {
        const bedOnly = (
            sleep_date: string,
            bed_time: string,
            asleep_minutes: number,
        ) => check(night({ sleep_date, bed_time, asleep_minutes }));
        expect(bedOnly(TODAY, "2026-12-20T06:00:00Z", 840)).toBeNull();
        expect(bedOnly(TODAY, "2026-12-20T06:00:00Z", 900)).toContain(
            "has not passed since bed_time",
        );
        expect(bedOnly("2026-12-18", "2026-12-18T20:00:00Z", 240)).toBeNull();
        expect(bedOnly("2026-12-18", "2026-12-18T20:00:00Z", 300)).toContain(
            "past the end of 2026-12-18",
        );
    });

    test("a night across midnight is fine, as is a nap-length span", () => {
        expect(
            check(
                night({
                    bed_time: "2026-12-19T23:00:00Z",
                    wake_time: "2026-12-20T07:00:00Z",
                }),
            ),
        ).toBeNull();
        expect(check(night())).toBeNull();
    });

    test("a future date", () => {
        expect(check(night({ sleep_date: "2026-12-21" }))).toContain(
            "2026-12-21 is in the future",
        );
    });

    test("wake_time on another local date", () => {
        const input = night({ wake_time: "2026-12-19T23:30:00Z" });
        expect(check(input)).toContain("wake_time falls on 2026-12-19");
        expect(check(input, KYIV)).toBeNull();
    });

    test("wake_time at or before bed_time", () => {
        for (const bed_time of ["2026-12-20T07:00:00Z", "2026-12-20T08:00:00Z"])
            expect(
                check(night({ bed_time, wake_time: "2026-12-20T07:00:00Z" })),
            ).toContain("wake_time is not after bed_time");
    });

    test("a span over 24 h, and exactly 24 h", () => {
        const wake_time = "2026-12-20T07:00:00Z";
        expect(
            check(night({ bed_time: "2026-12-19T06:59:00Z", wake_time })),
        ).toContain("at most 24 h");
        expect(
            check(night({ bed_time: "2026-12-19T07:00:00Z", wake_time })),
        ).toBeNull();
    });

    test("asleep longer than the span, with a minute for rounding", () => {
        const times = {
            bed_time: "2026-12-20T00:00:00Z",
            wake_time: "2026-12-20T07:00:00Z",
        };
        expect(check(night({ ...times, asleep_minutes: 421 }))).toBeNull();
        expect(check(night({ ...times, asleep_minutes: 422 }))).toContain(
            "7 h 2 min asleep is longer than the 7 h between",
        );
    });

    test("a DST night is measured between instants", () => {
        // Kyiv springs forward on 2026-03-29: 23:00 to 07:00 is 7 hours.
        const spring = {
            sleep_date: "2026-03-29",
            bed_time: "2026-03-28T21:00:00Z",
            wake_time: "2026-03-29T04:00:00Z",
        };
        expect(check({ ...spring, asleep_minutes: 420 }, KYIV)).toBeNull();
        expect(check({ ...spring, asleep_minutes: 480 }, KYIV)).toContain(
            "longer than the 7 h between",
        );
        // And falls back on 2026-10-25: the same clock times are 9 hours.
        expect(
            check(
                {
                    sleep_date: "2026-10-25",
                    bed_time: "2026-10-24T20:00:00Z",
                    wake_time: "2026-10-25T05:00:00Z",
                    asleep_minutes: 540,
                },
                KYIV,
            ),
        ).toBeNull();
    });

    test("bed_time alone is on the wake-up date or the day before", () => {
        expect(check(night({ bed_time: "2026-12-20T01:00:00Z" }))).toBeNull();
        expect(check(night({ bed_time: "2026-12-19T00:00:00Z" }))).toBeNull();
        for (const [sleep_date, bed_time] of [
            [TODAY, "2026-12-18T23:59:00Z"],
            ["2026-12-19", "2026-12-20T01:00:00Z"],
        ] as const)
            expect(check(night({ sleep_date, bed_time }))).toContain(
                "bed_time falls on",
            );
    });
});

describe("isSameSleep", () => {
    test("compares times as instants, whatever their spelling", () => {
        const stored = entry({ wake_time: "2026-12-20T05:00:00+00:00" });
        const input = night({
            asleep_minutes: 445,
            wake_time: "2026-12-20T05:00:00.000Z",
        });
        expect(isSameSleep(stored, input)).toBe(true);
    });

    test("any differing or missing field is a difference", () => {
        const stored = entry({ bed_time: "2026-12-19T21:00:00+00:00" });
        const same = night({
            asleep_minutes: 445,
            bed_time: "2026-12-19T21:00:00Z",
        });
        expect(isSameSleep(stored, same)).toBe(true);
        for (const over of [
            { asleep_minutes: 444 },
            { bed_time: undefined },
            { bed_time: "2026-12-19T21:01:00Z" },
            { wake_time: "2026-12-20T05:00:00Z" },
            { notes: "x" },
        ])
            expect(isSameSleep(stored, { ...same, ...over })).toBe(false);
    });
});

describe("sleep text", () => {
    const times = {
        bed_time: "2026-12-19T21:10:00+00:00",
        wake_time: "2026-12-20T05:05:00+00:00",
    };

    test("bed the evening before carries its date; notes stay on one line", () => {
        expect(
            sleepDetails(entry({ ...times, notes: "woke\n twice" }), KYIV),
        ).toBe(
            "7 h 25 min asleep, bed 2026-12-19 23:10, wake 07:05 (woke twice)",
        );
    });

    test("another timezone moves the clock times, never the night", () => {
        const text = sleepListing({
            entries: [entry(times)],
            tz: "Pacific/Auckland",
            endDate: TODAY,
            nightsInRange: null,
            maxChars: 40_000,
        });
        expect(text).toContain("- 2026-12-20: 7 h 25 min asleep, bed 10:10");
        expect(text).toContain("wake 18:05");
        expect(text).not.toContain("Average");
    });

    test("the average covers only the nights logged", () => {
        const text = sleepListing({
            entries: [
                entry({ sleep_date: "2026-12-14", asleep_minutes: 400 }),
                entry({ asleep_minutes: 500 }),
            ],
            tz: KYIV,
            endDate: TODAY,
            nightsInRange: 7,
            maxChars: 40_000,
        });
        expect(text).toContain("Average: 7 h 30 min asleep");
        expect(text).toContain("2 of 7 nights logged");
        expect(text).not.toContain("Times are local");
    });

    test("a long listing stops at a whole night and keeps the full average", () => {
        const entries = [300, 400, 500, 600].map((asleep_minutes, i) =>
            entry({
                sleep_date: shiftLocalDate("2026-12-17", i),
                asleep_minutes,
                notes: "n".repeat(200),
            }),
        );
        const text = sleepListing({
            entries,
            tz: KYIV,
            endDate: TODAY,
            nightsInRange: 4,
            maxChars: 750,
        });
        expect(text.match(/^- /gm)).toHaveLength(2);
        expect(text).toContain("Listing stops after 2026-12-18");
        expect(text).toContain("start_date 2026-12-19 and end_date 2026-12-20");
        expect(text).toContain("Average: 7 h 30 min");
        expect(text).toContain("4 of 4 nights logged");
    });

    test("the first night is shown however long it is", () => {
        const text = sleepListing({
            entries: [entry({ notes: "n".repeat(500) })],
            tz: KYIV,
            endDate: TODAY,
            nightsInRange: null,
            maxChars: 10,
        });
        expect(text).toContain("n".repeat(500));
        expect(text).not.toContain("Listing stops");
    });
});

// ---------- the store, against an in-memory PostgREST on a stubbed fetch ----------

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

describe("sleep_log store", () => {
    let rows: SleepEntry[] = [];
    let deletedTables: string[] = [];
    let maxRows = 1000;
    let fetchSpy: ReturnType<typeof spyOn>;
    const envBefore = {
        url: process.env.SUPABASE_URL,
        key: process.env.SUPABASE_SECRET_KEY,
    };

    const json = (body: unknown, status = 200, range?: string) =>
        new Response(JSON.stringify(body), {
            status,
            headers: {
                "content-type": "application/json",
                ...(range ? { "content-range": range } : {}),
            },
        });

    async function fakePostgrest(
        input: string | URL | Request,
        init?: RequestInit,
    ): Promise<Response> {
        const req =
            input instanceof Request
                ? new Request(input, init)
                : new Request(input.toString(), init);
        const url = new URL(req.url);
        const q = url.searchParams;
        const table = url.pathname.replace(/^\/rest\/v1\//, "");
        if (table !== "sleep_log") {
            // Only account deletion reaches anything else.
            if (req.method === "DELETE") deletedTables.push(table);
            if (table === "rpc/disconnect_partner") return json("none");
            return json(req.method === "DELETE" ? [] : {});
        }
        if (req.method === "POST") {
            const body = (await req.json()) as SleepEntry;
            if (
                rows.some(
                    (r) =>
                        r.user_id === body.user_id &&
                        r.sleep_date === body.sleep_date,
                )
            )
                return json({ code: "23505", message: "duplicate key" }, 409);
            const row = entry({ ...body, id: crypto.randomUUID() });
            rows.push(row);
            return json(row, 201);
        }
        const matches = rows
            .filter((r) =>
                [...q.entries()].every(([k, v]) => {
                    const actual = String(r[k as keyof SleepEntry]);
                    if (v.startsWith("eq.")) return actual === v.slice(3);
                    if (v.startsWith("gte.")) return actual >= v.slice(4);
                    if (v.startsWith("lte.")) return actual <= v.slice(4);
                    return true;
                }),
            )
            .sort((a, b) => (a.sleep_date < b.sleep_date ? -1 : 1));
        if (req.method === "DELETE") {
            deletedTables.push(table);
            rows = rows.filter((r) => !matches.includes(r));
            return json(matches.map((r) => ({ id: r.id })));
        }
        const offset = Number(q.get("offset") ?? 0);
        const limit = Math.min(Number(q.get("limit") ?? maxRows), maxRows);
        const page = matches.slice(offset, offset + limit);
        return json(
            page,
            200,
            `${offset}-${offset + page.length}/${matches.length}`,
        );
    }

    beforeAll(() => {
        process.env.SUPABASE_URL ??= "http://supabase.test";
        process.env.SUPABASE_SECRET_KEY ??= "test-key";
        fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
            fakePostgrest as typeof fetch,
        );
    });

    afterAll(() => {
        fetchSpy.mockRestore();
        if (envBefore.url === undefined) delete process.env.SUPABASE_URL;
        if (envBefore.key === undefined) delete process.env.SUPABASE_SECRET_KEY;
    });

    beforeEach(() => {
        rows = [];
        deletedTables = [];
        maxRows = 1000;
    });

    test("a repeat adds nothing, escaped and blank notes included", async () => {
        const input = night({ notes: "\\u0441\\u043e\\u043d " });
        const first = await insertSleep(USER, input);
        expect(first.outcome).toBe("logged");
        expect(first.entry.notes).toBe("сон");
        const again = await insertSleep(USER, input);
        expect(again.outcome).toBe("same");
        expect(again.entry.id).toBe(first.entry.id);

        const blank = night({ sleep_date: "2026-12-19", notes: "  " });
        expect((await insertSleep(USER, blank)).entry.notes).toBeNull();
        expect((await insertSleep(USER, blank)).outcome).toBe("same");
        expect(rows).toHaveLength(2);
    });

    test("other values leave the stored row untouched", async () => {
        const first = await insertSleep(USER, night());
        const other = await insertSleep(USER, night({ asleep_minutes: 300 }));
        expect(other).toEqual({ entry: first.entry, outcome: "conflict" });
        expect(rows).toHaveLength(1);
        expect(rows[0]!.asleep_minutes).toBe(420);
        // Another user's night on the same date is no conflict.
        expect((await insertSleep(OTHER, night())).outcome).toBe("logged");
    });

    test("two calls racing for one date store one row", async () => {
        const results = await Promise.all([
            insertSleep(USER, night()),
            insertSleep(USER, night({ asleep_minutes: 300 })),
            insertSleep(USER, night()),
        ]);
        expect(rows).toHaveLength(1);
        const outcomes = results.map((r) => r.outcome);
        expect(outcomes.filter((o) => o === "logged")).toHaveLength(1);
        for (const r of results) expect(r.entry.id).toBe(rows[0]!.id);
    });

    const seed = (count: number) => {
        for (let i = 0; i < count; i++)
            rows.push(
                entry({
                    id: crypto.randomUUID(),
                    user_id: USER,
                    sleep_date: shiftLocalDate("2020-01-01", i),
                }),
            );
        rows.push(entry({ id: crypto.randomUUID(), user_id: OTHER }));
        rows.reverse();
    };

    test("getSleepInRange keeps both bounds and only this user", async () => {
        seed(10);
        const got = await getSleepInRange(USER, "2020-01-03", "2020-01-05");
        expect(got.map((r) => r.sleep_date)).toEqual([
            "2020-01-03",
            "2020-01-04",
            "2020-01-05",
        ]);
    });

    test("readers page past 1000 rows in order", async () => {
        seed(1300);
        for (const got of [
            await getAllSleep(USER),
            await getSleepInRange(USER, "2020-01-01", "2026-01-01"),
        ]) {
            expect(got).toHaveLength(1300);
            const dates = got.map((r) => r.sleep_date);
            expect(dates).toEqual([...dates].sort());
        }
    });

    test("readers throw rather than return a truncated list", async () => {
        seed(20);
        maxRows = 5;
        await expect(
            getSleepInRange(USER, "2020-01-01", "2026-01-01"),
        ).rejects.toThrow("result would be truncated");
        await expect(getAllSleep(USER)).rejects.toThrow(
            "export would be truncated",
        );
    });

    test("deleteSleep removes only the user's own row and frees its date", async () => {
        const { entry: row } = await insertSleep(USER, night());
        expect(await deleteSleep(OTHER, row.id)).toBe(false);
        expect(await deleteSleep(USER, row.id)).toBe(true);
        expect(await deleteSleep(USER, row.id)).toBe(false);
        expect((await insertSleep(USER, night())).outcome).toBe("logged");
    });

    test("account deletion removes the user's sleep rows", async () => {
        seed(3);
        await deleteAllUserData(USER);
        expect(deletedTables).toContain("sleep_log");
        expect(rows.map((r) => r.user_id)).toEqual([OTHER]);
    });
});
