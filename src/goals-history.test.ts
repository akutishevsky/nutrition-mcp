import { test, expect, describe } from "bun:test";
import {
    GOAL_COLUMNS,
    goalsOnDate,
    goalsOnDateResolver,
    pickGoals,
    sameGoals,
    withCurrentGoals,
    type GoalValues,
    type NutritionGoalsHistoryRow,
} from "./goals-history.js";

function goals(overrides: Partial<GoalValues> = {}): GoalValues {
    const out = {} as GoalValues;
    for (const c of GOAL_COLUMNS) out[c] = null;
    return { ...out, ...overrides };
}

function row(
    effective_at: string,
    overrides: Partial<GoalValues> = {},
): NutritionGoalsHistoryRow {
    return { effective_at, ...goals(overrides) };
}

// Two changes: 2,000 kcal from Mar 1 (10:00Z), 1,800 kcal from Mar 10 at
// 21:30Z.
const HISTORY = [
    row("2026-03-01T10:00:00.000Z", { daily_calories: 2000 }),
    row("2026-03-10T21:30:00.000Z", { daily_calories: 1800 }),
];

describe("goalsOnDate", () => {
    test("weekday-only edits and removals take effect on the local date", () => {
        const initial = row("2026-10-01T00:00:00Z", { daily_calories: 2000 });
        const changed = {
            ...initial,
            weekday_goals: { "6": { daily_calories: 2500 } },
            updated_at: "2026-11-08T01:00:00Z",
        };
        const history = withCurrentGoals([initial], changed);
        const removed = withCurrentGoals(history, {
            ...changed,
            weekday_goals: null,
            updated_at: "2026-11-10T12:00:00Z",
        });
        expect(removed).toHaveLength(3);
        const resolve = goalsOnDateResolver(removed, "America/Los_Angeles");
        expect(resolve("2026-11-07")?.goals.daily_calories).toBe(2500);
        expect(resolve("2026-11-08")?.goals.daily_calories).toBe(2000);
        expect(resolve("2026-11-14")?.goals.daily_calories).toBe(2000);
        expect(resolve("2026-11-07")?.goals.daily_calories).toBe(2500);
        expect(
            goalsOnDate(removed, "2026-11-07", "UTC")?.goals.daily_calories,
        ).toBe(2000);
        expect(history[1]?.daily_calories).toBe(2000);
    });
    test("no history at all means no targets", () => {
        expect(goalsOnDate([], "2026-03-05", "UTC")).toBeNull();
    });

    test("the exact day a row took effect uses that row", () => {
        expect(goalsOnDate(HISTORY, "2026-03-01", "UTC")).toEqual({
            goals: goals({ daily_calories: 2000 }),
            assumed: false,
        });
    });

    test("a day between changes uses the latest row on or before it", () => {
        expect(goalsOnDate(HISTORY, "2026-03-09", "UTC")?.goals).toEqual(
            goals({ daily_calories: 2000 }),
        );
        expect(goalsOnDate(HISTORY, "2026-04-30", "UTC")).toEqual({
            goals: goals({ daily_calories: 1800 }),
            assumed: false,
        });
    });

    test("a change during the day applies to that whole day", () => {
        // Set at 21:30Z: the morning of Mar 10 already counts against 1,800.
        expect(goalsOnDate(HISTORY, "2026-03-10", "UTC")?.goals).toEqual(
            goals({ daily_calories: 1800 }),
        );
    });

    test("several changes on one day: the last one wins", () => {
        const history = [
            row("2026-03-01T08:00:00.000Z", { daily_calories: 2000 }),
            row("2026-03-01T09:00:00.000Z", { daily_calories: 2100 }),
            row("2026-03-01T20:00:00.000Z", { daily_calories: 2200 }),
        ];
        expect(goalsOnDate(history, "2026-03-01", "UTC")?.goals).toEqual(
            goals({ daily_calories: 2200 }),
        );
    });

    test("before the first row, the earliest row is assumed", () => {
        expect(goalsOnDate(HISTORY, "2026-02-28", "UTC")).toEqual({
            goals: goals({ daily_calories: 2000 }),
            assumed: true,
        });
        expect(goalsOnDate(HISTORY, "2020-01-01", "UTC")?.assumed).toBe(true);
    });

    test("the timezone decides which local day a change lands on", () => {
        // 21:30Z on Mar 10 is 06:30 on Mar 11 in Tokyo (UTC+9), so there
        // Mar 10 keeps 2,000 and the change starts on Mar 11.
        expect(goalsOnDate(HISTORY, "2026-03-10", "Asia/Tokyo")?.goals).toEqual(
            goals({ daily_calories: 2000 }),
        );
        expect(goalsOnDate(HISTORY, "2026-03-11", "Asia/Tokyo")?.goals).toEqual(
            goals({ daily_calories: 1800 }),
        );
        // West of UTC it goes the other way: a 03:00Z change on Mar 1 is the
        // evening of Feb 28 in New York, so Feb 28 is covered, not assumed.
        const early = [
            row("2026-03-01T03:00:00.000Z", { daily_calories: 2000 }),
        ];
        expect(goalsOnDate(early, "2026-02-28", "America/New_York")).toEqual({
            goals: goals({ daily_calories: 2000 }),
            assumed: false,
        });
        expect(goalsOnDate(early, "2026-02-28", "UTC")?.assumed).toBe(true);
    });
});

describe("pickGoals", () => {
    test("keeps the ten goal columns, coerces numeric strings, nulls the rest", () => {
        const picked = pickGoals({
            daily_calories: 2000,
            daily_protein_g: "150.5" as unknown as number,
            daily_carbs_g: "not a number" as unknown as number,
            user_id: "u1",
            effective_at: "2026-03-01T00:00:00.000Z",
        } as Record<string, unknown>);
        expect(Object.keys(picked)).toEqual([...GOAL_COLUMNS]);
        expect(picked.daily_calories).toBe(2000);
        expect(picked.daily_protein_g).toBe(150.5);
        expect(picked.daily_carbs_g).toBeNull();
        expect(picked.daily_fat_g).toBeNull();
    });
});

describe("sameGoals", () => {
    test("equal column by column", () => {
        expect(
            sameGoals(
                goals({ daily_calories: 2000 }),
                goals({ daily_calories: 2000 }),
            ),
        ).toBe(true);
    });

    test("any one column differing is a change, null vs 0 included", () => {
        expect(
            sameGoals(
                goals({ daily_calories: 2000 }),
                goals({ daily_calories: 2001 }),
            ),
        ).toBe(false);
        expect(
            sameGoals(
                goals({ daily_alcohol_g: 0 }),
                goals({ daily_alcohol_g: null }),
            ),
        ).toBe(false);
    });
});

describe("withCurrentGoals", () => {
    const current = (updated_at: string, kcal: number) => ({
        ...goals({ daily_calories: kcal }),
        updated_at,
    });

    test("no current row: history as is", () => {
        expect(withCurrentGoals(HISTORY, null)).toEqual(HISTORY);
    });

    test("empty history: the current row is the one entry", () => {
        expect(
            withCurrentGoals([], current("2026-03-03T09:00:00+00:00", 1900)),
        ).toEqual([row("2026-03-03T09:00:00.000Z", { daily_calories: 1900 })]);
    });

    test("newer and different: appended", () => {
        const merged = withCurrentGoals(
            HISTORY,
            current("2026-03-12T08:00:00.000Z", 1700),
        );
        expect(merged).toEqual([
            ...HISTORY,
            row("2026-03-12T08:00:00.000Z", { daily_calories: 1700 }),
        ]);
        expect(goalsOnDate(merged, "2026-03-12", "UTC")?.goals).toEqual(
            goals({ daily_calories: 1700 }),
        );
    });

    test("newer but the same values (a no-op save): nothing", () => {
        expect(
            withCurrentGoals(
                HISTORY,
                current("2026-03-12T08:00:00.000Z", 1800),
            ),
        ).toEqual(HISTORY);
    });

    test("the same instant as the latest row: nothing", () => {
        expect(
            withCurrentGoals(
                HISTORY,
                current("2026-03-10T21:30:00.000Z", 1700),
            ),
        ).toEqual(HISTORY);
    });

    test("different but older than the latest row (racing saves): nothing", () => {
        expect(
            withCurrentGoals(
                HISTORY,
                current("2026-03-05T08:00:00.000Z", 1700),
            ),
        ).toEqual(HISTORY);
    });

    test("an unparseable updated_at: nothing", () => {
        expect(withCurrentGoals(HISTORY, current("not a date", 1700))).toEqual(
            HISTORY,
        );
        expect(withCurrentGoals([], current("not a date", 1700))).toEqual([]);
    });

    test("does not mutate the history passed in", () => {
        const input = [...HISTORY];
        withCurrentGoals(input, current("2026-03-12T08:00:00.000Z", 1700));
        expect(input).toEqual(HISTORY);
    });
});

describe("added-sugar goal column", () => {
    test("sits right after daily_sugar_g in GOAL_COLUMNS", () => {
        const cols: readonly string[] = GOAL_COLUMNS;
        const sugar = cols.indexOf("daily_sugar_g");
        expect(sugar).toBeGreaterThanOrEqual(0);
        expect(cols[sugar + 1]).toBe("daily_added_sugar_g");
    });

    test("pickGoals coerces it like any other column, keeping 0", () => {
        expect(pickGoals({ daily_added_sugar_g: "25.50" })).toMatchObject({
            daily_added_sugar_g: 25.5,
        });
        expect(pickGoals({ daily_added_sugar_g: 0 }).daily_added_sugar_g).toBe(
            0,
        );
        // Rows written before the column existed simply lack it.
        expect(pickGoals({ daily_sugar_g: 50 }).daily_added_sugar_g).toBeNull();
    });

    test("a change to it alone makes two goal sets differ", () => {
        expect(
            sameGoals(
                goals({ daily_added_sugar_g: 25 }),
                goals({ daily_added_sugar_g: 0 }),
            ),
        ).toBe(false);
        expect(
            sameGoals(
                goals({ daily_added_sugar_g: 25 }),
                goals({ daily_added_sugar_g: 25 }),
            ),
        ).toBe(true);
    });
});

// The added-sugar migration must create every column the code writes; a
// rename or a dropped column would otherwise only surface as a failed insert
// in production.
test("the added-sugar migration adds the columns the code writes", async () => {
    const read = (name: string) =>
        Bun.file(
            new URL(`../supabase/migrations/${name}`, import.meta.url),
        ).text();
    const sql = (await read("20261006120000_added_sugar.sql")).replace(
        /\s+/g,
        " ",
    );
    const history = await read("20261005120000_nutrition_goals_history.sql");

    expect(sql).toContain(
        "alter table public.meals add column if not exists added_sugar_g numeric check (added_sugar_g >= 0);",
    );
    for (const table of ["nutrition_goals", "nutrition_goals_history"]) {
        expect(sql).toContain(
            `alter table public.${table} add column if not exists daily_added_sugar_g numeric(6, 2) check (daily_added_sugar_g >= 0);`,
        );
    }
    // Every goal column the history table did not start with comes from one of
    // the migrations that followed it (added sugar, saturated fat, sodium).
    const later =
        sql +
        (await read("20261010150000_saturated_trans_fat.sql")) +
        (await read("20261024120000_sodium.sql"));
    const added = GOAL_COLUMNS.filter(
        (c) => !new RegExp(`\\b${c}\\b`).test(history),
    );
    expect(added.length).toBeGreaterThan(0);
    for (const c of added) expect(later).toMatch(new RegExp(`\\b${c}\\b`));
});

describe("saturated-fat goal column", () => {
    test("sits right after daily_fat_g in GOAL_COLUMNS", () => {
        const cols: readonly string[] = GOAL_COLUMNS;
        const fat = cols.indexOf("daily_fat_g");
        expect(fat).toBeGreaterThanOrEqual(0);
        expect(cols[fat + 1]).toBe("daily_saturated_fat_g");
    });

    test("pickGoals keeps 0 (a real limit) and reads a missing value as null", () => {
        expect(
            pickGoals({ daily_saturated_fat_g: "20.00" }).daily_saturated_fat_g,
        ).toBe(20);
        expect(
            pickGoals({ daily_saturated_fat_g: 0 }).daily_saturated_fat_g,
        ).toBe(0);
        expect(pickGoals({ daily_fat_g: 70 }).daily_saturated_fat_g).toBeNull();
    });

    test("a change to it alone makes two goal sets differ", () => {
        expect(
            sameGoals(
                goals({ daily_saturated_fat_g: 20 }),
                goals({ daily_saturated_fat_g: 0 }),
            ),
        ).toBe(false);
    });
});

test("the saturated-fat migration adds the goal column to both goal tables", async () => {
    const sql = (
        await Bun.file(
            new URL(
                "../supabase/migrations/20261010150000_saturated_trans_fat.sql",
                import.meta.url,
            ),
        ).text()
    ).replace(/\s+/g, " ");
    for (const table of ["nutrition_goals", "nutrition_goals_history"]) {
        expect(sql).toContain(
            `alter table public.${table} add column if not exists daily_saturated_fat_g numeric(6, 2) check (daily_saturated_fat_g >= 0);`,
        );
    }
});

describe("goalsOnDateResolver", () => {
    function everyDay(year: number): string[] {
        const out: string[] = [];
        const d = new Date(Date.UTC(year, 0, 1));
        while (d.getUTCFullYear() === year) {
            out.push(d.toISOString().slice(0, 10));
            d.setUTCDate(d.getUTCDate() + 1);
        }
        return out;
    }

    // 50 rows across 2025-2026, some on the same local day, some within an
    // hour of UTC midnight so the zone moves them to another local day.
    const MANY = Array.from({ length: 50 }, (_, i) =>
        row(
            new Date(
                Date.UTC(2025, 11, 1) + i * 7.3 * 86400000 + (i % 4) * 3600000,
            ).toISOString(),
            { daily_calories: 1500 + i * 10, daily_protein_g: i },
        ),
    );
    const SAME_DAY = [
        row("2026-02-01T00:30:00.000Z", { daily_calories: 1000 }),
        row("2026-02-01T12:00:00.000Z", { daily_calories: 1100 }),
        row("2026-02-01T23:30:00.000Z", { daily_calories: 1200 }),
    ];
    // Out of order: goalsOnDate stops at the first row dated after the day,
    // so the resolver must too.
    const UNSORTED = [
        row("2026-05-01T10:00:00.000Z", { daily_calories: 2000 }),
        row("2026-03-01T10:00:00.000Z", { daily_calories: 1800 }),
        row("2026-08-01T10:00:00.000Z", { daily_calories: 1600 }),
    ];
    const HISTORIES: [string, NutritionGoalsHistoryRow[]][] = [
        ["empty", []],
        ["two rows", HISTORY],
        ["one row mid-year (assumed before it)", [HISTORY[1]!]],
        ["fifty rows", MANY],
        ["same local day", SAME_DAY],
        ["unsorted", UNSORTED],
    ];
    const ZONES = [
        "UTC",
        "Europe/Kyiv",
        "America/Los_Angeles",
        "Pacific/Kiritimati",
    ];

    for (const [name, history] of HISTORIES) {
        test(`equals goalsOnDate on every day of 2026: ${name}`, () => {
            for (const tz of ZONES) {
                const days = everyDay(2026);
                const resolve = goalsOnDateResolver(history, tz);
                for (const day of days)
                    expect([tz, day, resolve(day)]).toEqual([
                        tz,
                        day,
                        goalsOnDate(history, day, tz),
                    ]);
                // Any order: dates out of sequence restart the walk.
                const shuffled = [...days].reverse();
                const again = goalsOnDateResolver(history, tz);
                for (const day of shuffled.filter((_, i) => i % 3 === 0))
                    expect([tz, day, again(day)]).toEqual([
                        tz,
                        day,
                        goalsOnDate(history, day, tz),
                    ]);
            }
        });
    }
});
