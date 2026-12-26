// The nutrients a user pins under the meal card's calorie gauge
// (set_widget_display's `pinned_metrics`): the real assembled widget script is
// run with a small stand-in DOM, and its own click handling is driven.
import { afterAll, describe, expect, test } from "bun:test";
import {
    PINNED_METRIC_KEYS,
    PINNED_METRICS,
    parsePinnedMetrics,
} from "../../src/pinned-metrics";
import { getWidgetHtml, WIDGET_PREFS_META_KEY } from "../../src/widgets";

const box = () => ({
    innerHTML: "",
    classList: { add() {}, remove() {}, toggle() {} },
});
let boxes: Record<string, ReturnType<typeof box>> = {};
const root = {
    innerHTML: "",
    querySelector: (sel: string) =>
        sel === ".gpins" && !root.innerHTML.includes("gpins")
            ? null
            : (boxes[sel] ?? null),
    querySelectorAll: () => [],
    addEventListener() {},
    contains: () => true,
};
const g = globalThis as { document?: unknown; window?: unknown };
const previous = { document: g.document, window: g.window };
g.document = {
    getElementById: () => root,
    addEventListener() {},
    querySelector: () => null,
    activeElement: null,
};
g.window = { addEventListener() {} };
afterAll(() => {
    g.document = previous.document;
    g.window = previous.window;
});

const html = await getWidgetHtml("meal-logged");
const script = html.slice(
    html.lastIndexOf("<script>") + "<script>".length,
    html.lastIndexOf("</script>"),
);
const widget = new Function(
    `${script.slice(0, script.indexOf("initWidget({"))}
     return { render, nvAct, SAMPLE, NV_DEFS };`,
)() as {
    render: (data: unknown, meta: unknown) => void;
    nvAct: (root: unknown, ctl: unknown, el: unknown) => void;
    SAMPLE: Record<string, any>;
    NV_DEFS: { key: string }[];
};

function draw(pinned: unknown, data: unknown = widget.SAMPLE) {
    boxes = { ".gcard": box(), ".gbody": box(), ".gpins": box() };
    widget.render(data, { [WIDGET_PREFS_META_KEY]: { v: 1, pinned } });
    return root.innerHTML;
}
const tap = (act: string, k = "") =>
    widget.nvAct(root, (root as unknown as { __nv: unknown }).__nv, {
        getAttribute: (a: string) => (a === "data-act" ? act : k),
    });
const keys = (markup: string) =>
    [...markup.matchAll(/data-act="row" data-k="(\w+)"/g)].map((m) => m[1]);

describe("pinned nutrients on the meal card", () => {
    test("every name the tool accepts is a nutrient the widget has, and the reverse", () => {
        expect(Object.values(PINNED_METRIC_KEYS).sort()).toEqual(
            widget.NV_DEFS.map((d) => d.key as never).sort(),
        );
    });

    test("nothing pinned leaves the card without the block", () => {
        expect(draw([])).not.toContain("gpins");
        expect(draw(undefined)).not.toContain("gpins");
        expect(draw("protein_g")).not.toContain("gpins");
    });

    test("pins show in the chosen order while collapsed", () => {
        expect(keys(draw(["fiber_g", "protein_g"]))).toEqual([
            "fiber_g",
            "protein_g",
        ]);
    });

    test("unknown and repeated names are dropped", () => {
        expect(keys(draw(["nope", "fat_g", "fat_g"]))).toEqual(["fat_g"]);
    });

    test("a tap opens a pin in place, without the full list", () => {
        draw(["protein_g", "sugar_g"]);
        tap("row", "sugar_g");
        expect(boxes[".gbody"]!.innerHTML).toBe("");
        expect(boxes[".gpins"]!.innerHTML).toContain("Turkey sandwich");
        expect(boxes[".gpins"]!.innerHTML).toMatch(
            /data-k="sugar_g"[^>]*aria-expanded="true"/,
        );
        tap("row", "sugar_g");
        expect(boxes[".gpins"]!.innerHTML).not.toContain("Turkey sandwich");
    });

    test("Show more lists the other nutrients only", () => {
        draw(["sugar_g", "protein_g"]);
        tap("tog");
        const rest = keys(boxes[".gbody"]!.innerHTML);
        expect(rest).toContain("carbs_g");
        expect(rest).not.toContain("sugar_g");
        expect(rest).not.toContain("protein_g");
        expect(keys(boxes[".gpins"]!.innerHTML)).toEqual([
            "sugar_g",
            "protein_g",
        ]);
    });

    test("a pin with no figure and no goal stays, as not recorded", () => {
        const out = draw(["sodium_mg"]);
        expect(keys(out)).toEqual(["sodium_mg"]);
        expect(out).toMatch(/not recorded/i);
    });

    test("a fiber 0 with no goal set reads as not recorded, not 0", () => {
        const s = widget.SAMPLE;
        const out = draw(["fiber_g"], {
            ...s,
            goals: { ...s.goals, fiber_g: null },
            totals: { ...s.totals, fiber_g: 0 },
            logged_meal: { ...s.logged_meal, fiber_g: null },
        });
        expect(keys(out)).toEqual(["fiber_g"]);
        expect(out).toMatch(/not recorded/i);
    });

    test("a fiber 0 the logged meal recorded itself is shown as 0", () => {
        const s = widget.SAMPLE;
        const out = draw(["fiber_g"], {
            ...s,
            goals: { ...s.goals, fiber_g: null },
            totals: { ...s.totals, fiber_g: 0 },
            logged_meal: { ...s.logged_meal, fiber_g: 0 },
        });
        expect(keys(out)).toEqual(["fiber_g"]);
        expect(out).not.toMatch(/not recorded/i);
    });

    test("alcohol stays hidden while its tracking is off", () => {
        expect(draw(["alcohol_g"])).not.toContain("gpins");
    });
});

test("parsePinnedMetrics keeps known names once, in order, at most three", () => {
    expect(PINNED_METRICS).toHaveLength(12);
    expect(parsePinnedMetrics(undefined)).toEqual([]);
    expect(parsePinnedMetrics("protein")).toEqual([]);
    expect(
        parsePinnedMetrics([
            "water",
            "toString",
            3,
            "water",
            "fat",
            "carbs",
            "sugar",
        ]),
    ).toEqual(["water", "fat", "carbs"]);
});
