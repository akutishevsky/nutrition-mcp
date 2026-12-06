// Issue #78: get_nutrition_summary averages fiber and sugar to 0 over a window
// where no meal recorded them, and says so with recorded_days of 0 ("the
// window has no data for it at all and its average is not a figure"). The
// summary card used to draw that 0 against the goal ("Fiber 0.0 g of 30 g"),
// the fabricated figure the field exists to prevent. The card now reads the
// count and shows "Not recorded"; a 0 from days that did record it still
// shows as 0.
//
// The real assembled widget script runs up to its bootstrap, with the DOM
// mount swapped for a capture, as in activity-credit.test.ts.
import { test, expect, describe, afterAll } from "bun:test";

const fakeRoot = {
    innerHTML: "",
    classList: { add() {}, remove() {}, toggle() {} },
    querySelector: () => null,
    addEventListener() {},
    contains: () => false,
};
const g = globalThis as { document?: unknown; window?: unknown };
const previous = { document: g.document, window: g.window };
g.document = {
    getElementById: () => fakeRoot,
    addEventListener() {},
    querySelector: () => null,
    activeElement: null,
};
g.window = {
    addEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {} }),
};
afterAll(() => {
    g.document = previous.document;
    g.window = previous.window;
});

type Row = { nr: boolean; value: string; body: string };
type Card = {
    /** One nutrient's row: its value and its opened body, as drawn. */
    row: (data: unknown, key: string) => Row;
    SAMPLE: Record<string, any>;
};

async function summaryCard(): Promise<Card> {
    const { getWidgetHtml } = await import("../../src/widgets");
    const html = await getWidgetHtml("nutrition-summary");
    const s = html.slice(
        html.lastIndexOf("<script>") + "<script>".length,
        html.lastIndexOf("</script>"),
    );
    const boot = s.indexOf("initWidget({");
    if (boot === -1) throw new Error("nutrition-summary: bootstrap not found");
    return new Function(
        `${s.slice(0, boot)}
         let __view = null;
         nvMount = (root, V) => { __view = V; };
         return {
             row(data, key) {
                 __view = null;
                 render(data, {});
                 const r = nvRows(__view).find((x) => x.key === key);
                 return {
                     nr: r.nr === true,
                     value: nvRowValue(r, __view),
                     body: nvBodyHtml(__view, r, { sel: key }, false),
                 };
             },
             SAMPLE,
         };`,
    )() as Card;
}

const plain = (html: string) =>
    html
        .replace(/<[^>]+>/g, "")
        .replace(/[  ]/g, " ")
        .trim();

describe("nutrition-summary: never-recorded fiber and sugar (#78)", async () => {
    const { row, SAMPLE } = await summaryCard();
    const goals = { ...SAMPLE.goals, fiber_g: 30, sugar_g: 45 };

    // `dates` logged days, each with fiber and sugar at the 0 the server
    // averages them to, and `rec` days that actually recorded them.
    const payload = (dates: string[], rec: number) => ({
        ...SAMPLE,
        start_date: dates[0],
        end_date: dates[dates.length - 1],
        days_in_range: dates.length,
        logged_days: dates.length,
        goals,
        averages: { ...SAMPLE.averages, fiber_g: 0, sugar_g: 0 },
        recorded_days: { ...SAMPLE.recorded_days, fiber_g: rec, sugar_g: rec },
        days: dates.map((date) => ({
            ...SAMPLE.days[0],
            date,
            fiber_g: 0,
            sugar_g: 0,
        })),
    });
    const DAY = ["2026-07-26"];
    const RANGE = ["2026-07-24", "2026-07-25", "2026-07-26"];

    test("one day: not recorded, never 0 against the goal", () => {
        const fiber = row(payload(DAY, 0), "fiber_g");
        expect(fiber.nr).toBe(true);
        expect(plain(fiber.value)).toBe("Not recorded / 30 g");
        expect(plain(fiber.body)).toBe(
            "Fiber wasn't recorded for that day's meals.",
        );
        const sugar = row(payload(DAY, 0), "sugar_g");
        expect(plain(sugar.value)).toBe("Not recorded / 45 g");
    });

    test("a range: not recorded on any day", () => {
        for (const [key, goal, name] of [
            ["fiber_g", "30", "Fiber"],
            ["sugar_g", "45", "Sugar"],
        ] as const) {
            const r = row(payload(RANGE, 0), key);
            expect(r.nr).toBe(true);
            expect(plain(r.value)).toBe(`Not recorded / ${goal} g`);
            expect(plain(r.body)).toBe(
                `${name} wasn't recorded on any day in this range.`,
            );
        }
    });

    test("a recorded 0 is still a figure", () => {
        const fiber = row(payload(DAY, 1), "fiber_g");
        expect(fiber.nr).toBe(false);
        expect(plain(fiber.value)).toBe("0 / 30 g");
        expect(plain(fiber.value)).not.toContain("Not recorded");
    });
});
