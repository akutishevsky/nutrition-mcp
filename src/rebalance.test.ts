import { describe, expect, test } from "bun:test";
import { dayCapacity, distributable, splitRebalance } from "./rebalance.js";
import { goalsWithAdjustment, goalSchedule } from "./goals-history.js";

describe("local weekly adjustments", () => {
    test.each([
        [0, [0, 0, 0]],
        [1, [1, 0, 0]],
        [35, [12, 12, 11]],
        [200, [67, 67, 66]],
        [201, [67, 67, 67]],
        [350, [117, 117, 116]],
        [450, [125, 125, 125]],
    ] as const)("splits %i without rounding up", (excess, expected) => {
        expect(splitRebalance(excess, [125, 125, 125])).toEqual([...expected]);
    });
    test("a floor, a skipped day and unassigned kcal", () => {
        const room = dayCapacity(1780, {
            cap_kcal: 125,
            floor_kcal: 1750,
            week_start: 1,
        });
        expect(splitRebalance(350, [0, 125, room])).toEqual([0, 125, 30]);
        expect(splitRebalance(11, [1, 100, 100])).toEqual([1, 5, 5]);
        expect(splitRebalance(1, [0, 0])).toEqual([0, 0]);
    });
    test("signed balance only funds unreserved excess, no rolling debt", () => {
        expect(distributable(350, 200, 0)).toBe(200);
        expect(distributable(350, -50, 0)).toBe(0);
        expect(distributable(35, 300, 100)).toBe(135);
        expect(distributable(35, 120, 100)).toBe(120);
        expect(distributable(35, 120, 0)).toBe(35);
        expect(distributable(-5, 120, 0)).toBe(0);
    });
    test("one local date only, and the approved base must still match", () => {
        const date = "2026-12-25",
            tz = "America/Sao_Paulo";
        const g = {
            daily_calories: 1900,
            weekday_goals: { "5": { daily_calories: 2100 } },
            rebalance: {
                limits: null,
                days: { [date]: { base: 2100, reduction: 117, tz } },
            },
        };
        expect(goalsWithAdjustment(g, date, tz).daily_calories).toBe(1983);
        const inUtc = (today: string) =>
            goalsWithAdjustment(g, date, "UTC", today).daily_calories;
        expect(inUtc("2026-12-24")).toBe(2100);
        expect(inUtc(date)).toBe(2100);
        // A later move must not rewrite a day that has passed.
        expect(inUtc("2026-12-26")).toBe(1983);
        expect(goalsWithAdjustment(g, "2027-01-01", tz).daily_calories).toBe(
            2100,
        );
        expect(
            goalSchedule(g, [], "2026-12-24", tz).target("daily_calories")!(
                date,
            ),
        ).toBe(1983);
        expect(g.weekday_goals["5"].daily_calories).toBe(2100);
        g.weekday_goals["5"].daily_calories = 1800;
        expect(goalsWithAdjustment(g, date, tz).daily_calories).toBe(1800);
    });
});
