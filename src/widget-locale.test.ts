// Which language a widget draws in: the saved one, else the host's, else the
// browser's, else English. Runs the shipped shared/bridge.js and shared/i18n.js.
import { describe, expect, test } from "bun:test";
import { listsSeveralFoods, totalsOnlyMealNote } from "./mcp/formatters.js";
import { WIDGET_STRINGS_COMPACT } from "./copy/widgets.js";
import { WIDGET_PREFS_META_KEY } from "./widgets.js";

const read = (name: string) =>
    Bun.file(`./public/widgets/src/shared/${name}`).text();
const src = `${await read("i18n.js")}\n${await read("bridge.js")}`;

function localeOf(
    saved: string | null,
    host: string | undefined,
    browser?: string,
): string {
    const api = new Function(
        "WIDGET_STRINGS",
        "window",
        "navigator",
        `${src}\nreturn { withHostLocale, pickLocale };`,
    )(WIDGET_STRINGS_COMPACT, {}, { language: browser }) as {
        withHostLocale: (d: object, m: object, h: object) => { locale: string };
        pickLocale: (explicit: string, host: string | null) => string;
    };
    // What the server sends: "en" for an unset language, plus the flag.
    const meta = saved
        ? {}
        : { [WIDGET_PREFS_META_KEY]: { v: 1, locale_unset: true } };
    const data = api.withHostLocale({ locale: saved ?? "en" }, meta, {
        locale: host,
    });
    return api.pickLocale(data.locale, host ?? null);
}

describe("widget language", () => {
    test("a saved language wins, English included", () => {
        expect(localeOf("uk", "en-US", "de")).toBe("uk");
        expect(localeOf("en", "uk-UA", "uk")).toBe("en");
    });
    test("unset follows the host, then the browser, then English", () => {
        expect(localeOf(null, "uk-UA", "en")).toBe("uk");
        expect(localeOf(null, undefined, "uk-UA")).toBe("uk");
        expect(localeOf(null, undefined, undefined)).toBe("en");
    });
    test("a host language without a translation shows English", () => {
        expect(localeOf(null, "ko-KR", "uk")).toBe("en");
    });
});

describe("a payload painted before the host answers", () => {
    async function rendered(meta: object, hostLocale: string) {
        const seen: string[] = [];
        const listeners: ((e: object) => void)[] = [];
        const parent = {
            postMessage: (m: { id?: number; method?: string }) => sent.push(m),
        };
        const sent: { id?: number; method?: string }[] = [];
        const el = () => ({
            style: {},
            innerHTML: "",
            appendChild() {},
            setAttribute() {},
            classList: { add() {} },
        });
        const root = el();
        const win = {
            parent,
            addEventListener: (t: string, f: (e: object) => void) =>
                t === "message" && listeners.push(f),
        };
        const doc = {
            getElementById: () => root,
            createElement: el,
            documentElement: el(),
            body: el(),
            addEventListener() {},
        };
        class RO {
            observe() {}
        }
        new Function(
            "WIDGET_STRINGS",
            "window",
            "document",
            "navigator",
            "ResizeObserver",
            "requestAnimationFrame",
            "parent",
            "seen",
            `${src}\ninitWidget({ name: "t", loading: "", coerce: (p) => p, render: (d) => { seen.push(pickLocale(d.locale, null)); document.getElementById().innerHTML = "x"; } });`,
        )(
            WIDGET_STRINGS_COMPACT,
            win,
            doc,
            { language: "en-US" },
            RO,
            () => 0,
            parent,
            seen,
        );
        const say = (data: object) =>
            listeners.forEach((f) => f({ source: parent, data }));
        say({
            jsonrpc: "2.0",
            method: "ui/notifications/tool-result",
            params: { structuredContent: { locale: "en" }, _meta: meta },
        });
        const init = sent.find((m) => m.method === "ui/initialize")!;
        say({
            jsonrpc: "2.0",
            id: init.id,
            result: { hostContext: { locale: hostLocale } },
        });
        await Bun.sleep(5);
        return seen;
    }
    const unset = { [WIDGET_PREFS_META_KEY]: { v: 1, locale_unset: true } };
    test("is repainted once in the host's language", async () => {
        expect(await rendered(unset, "uk-UA")).toEqual(["en", "uk"]);
    });
    test("is left alone when the language is saved or unchanged", async () => {
        expect(await rendered({}, "uk-UA")).toEqual(["en"]);
        expect(await rendered(unset, "en-GB")).toEqual(["en"]);
    });
});

describe("the totals-only note", () => {
    test("reads a list of foods in any language", () => {
        for (const d of [
            'Обід: гречка 100 г (суха), курка 120 г, кефір "Свіжий" 2,5% 200 г, чай',
            "Rice (100 g), chicken (120 g), milk (200 ml)",
            "鸡胸肉100克\uFF0C糙米饭150克\u3001西兰花80克",
        ]) {
            expect(listsSeveralFoods(d), d).toBe(true);
        }
    });
    test("stays quiet for one food", () => {
        for (const d of [
            "Oatmeal",
            "Кефір 2,5% 200 г",
            "Pad thai with chicken (1 plate, finished) at Thai Basil",
            "Яєчня з 2 яєць, велика",
            "Latte, large, oat milk",
            "Greek yogurt, 2% fat, 150 g",
            "Coca-Cola Zero, 330 ml can, 1 can",
            "Steak (200 g, medium rare, no oil)",
        ]) {
            expect(listsSeveralFoods(d), d).toBe(false);
            expect(totalsOnlyMealNote({ id: "m1", description: d })).toBe("");
        }
    });
});
