import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { DASHBOARD_EN } from "./copy/dashboard.js";
import { createPersonalApi } from "./personal-api.js";
import { HTML_LANG, SITE_LOCALES, type SiteLocale } from "./routes.js";

// Runs public/dashboard.js itself against a fake DOM and a fake API. Most tests
// drive its API dialog: the endpoint reference and the personal keys, over an
// account with nothing logged. The last ones play the framed widgets, to see
// what the page sends them. Only the DOM the script uses is here.

const SCRIPT = readFileSync(
    new URL("../public/dashboard.js", import.meta.url),
    "utf8",
);
const T = DASHBOARD_EN.keys;
const RETRY = DASHBOARD_EN.error.retry;
const KEYS = "/api/dashboard/api-keys";
const TOOL = "/api/dashboard/tool/";

/* ---------------- the DOM ---------------- */

type Listener = (e: any) => void;

class Target {
    listeners: Record<string, Listener[]> = {};
    addEventListener(type: string, fn: Listener) {
        (this.listeners[type] ??= []).push(fn);
    }
    removeEventListener(type: string, fn: Listener) {
        this.listeners[type] = (this.listeners[type] ?? []).filter(
            (f) => f !== fn,
        );
    }
    /** Runs the listeners and returns whether one prevented the default. */
    fire(type: string, props: Record<string, unknown> = {}): boolean {
        let prevented = false;
        const event = { ...props, preventDefault: () => (prevented = true) };
        for (const fn of [...(this.listeners[type] ?? [])]) fn(event);
        return prevented;
    }
}

class Text {
    parent: El | null = null;
    constructor(public textContent: string) {}
}

class El extends Target {
    parent: El | null = null;
    childNodes: (El | Text)[] = [];
    attrs: Record<string, string> = {};
    style: Record<string, string> = {};
    className = "";
    value = "";
    hidden = false;
    disabled = false;
    open = false;
    classList = { add() {}, remove() {} };
    /** An iframe's window: what the page posts to it. */
    contentWindow = {
        got: [] as any[],
        postMessage(message: any) {
            this.got.push(message);
        },
    };
    constructor(
        public tag: string,
        private doc: { active: El | null },
    ) {
        super();
    }
    get firstChild(): El | Text | null {
        return this.childNodes[0] ?? null;
    }
    get lastChild(): El | Text | null {
        return this.childNodes.at(-1) ?? null;
    }
    get textContent(): string {
        return this.childNodes.map((n) => n.textContent).join("");
    }
    set textContent(v: string) {
        this.childNodes = [];
        if (v) this.appendChild(new Text(v));
    }
    get isConnected(): boolean {
        return this.tag === "body" || !!this.parent?.isConnected;
    }
    setAttribute(k: string, v: unknown) {
        this.attrs[k] = String(v);
    }
    getAttribute(k: string) {
        return this.attrs[k] ?? null;
    }
    removeAttribute(k: string) {
        delete this.attrs[k];
    }
    appendChild(n: El | Text) {
        n.parent?.removeChild(n);
        n.parent = this;
        this.childNodes.push(n);
        return n;
    }
    removeChild(n: El | Text) {
        this.childNodes = this.childNodes.filter((c) => c !== n);
        n.parent = null;
        return n;
    }
    remove() {
        this.parent?.removeChild(this);
    }
    closest() {
        return null;
    }
    focus() {
        if (!this.disabled && !this.hidden) this.doc.active = this;
    }
    showModal() {
        this.open = true;
    }
    close() {
        this.open = false;
        this.fire("close");
    }
    all(): El[] {
        return this.childNodes.flatMap((n) =>
            n instanceof El ? [n, ...n.all()] : [],
        );
    }
    byTag(tag: string) {
        return this.all().filter((n) => n.tag === tag);
    }
    /** What a screen reader calls it. */
    get label(): string {
        const read = this.childNodes.map((n) => {
            if (n instanceof Text) return n.textContent;
            return n.attrs["aria-hidden"] ? "" : n.label;
        });
        return this.attrs["aria-label"] ?? read.join("");
    }
}

/* ---------------- the API ---------------- */

const SECRET = "test-only-key-value-WXYZ";
const row = (id: string, name: string, last_used_at: string | null) => ({
    id,
    name,
    last_four: id.slice(-4),
    created_at: "2026-12-20T10:00:00Z",
    expires_at: "2027-01-03T10:00:00Z",
    last_used_at,
    expired: false,
});
const USED = row("id-aaaa", "Watch", "2026-12-27T10:00:00Z");
const UNUSED = row("id-bbbb", "Notes", null);

let server: {
    keys: (typeof USED)[];
    timezone: string;
    /** The status every key change is answered with, when not a success. */
    refuse: number | null;
    /** Key changes wait for this before they are answered. */
    gate: Promise<void> | null;
    /** The language saved in chat, sent with every tool result. Null is an
     *  account with nothing logged, which runs no tools. */
    savedLocale: string | null;
    calls: { method: string; path: string; body: any }[];
};
beforeEach(() => {
    server = {
        keys: [USED, UNUSED],
        timezone: "Europe/Kyiv",
        refuse: null,
        gate: null,
        savedLocale: null,
        calls: [],
    };
});
const posts = () => server.calls.filter((c) => c.method === "POST");
const keyCalls = () => server.calls.filter((c) => c.path.startsWith(KEYS));

/** Holds the answer to the next key change until the returned call. */
function holdAnswer() {
    const { promise, resolve } = Promise.withResolvers<void>();
    server.gate = promise;
    return async () => {
        resolve();
        await settle();
    };
}

const json = (body: object, status = 200) =>
    new Response(JSON.stringify({ ok: status < 400, ...body }), { status });

async function changeKeys(path: string, body: any) {
    await server.gate;
    if (server.refuse) return json({ error: "refused" }, server.refuse);
    if (path !== KEYS) {
        server.keys = server.keys.filter(
            (k) => path !== `${KEYS}/${k.id}/revoke`,
        );
        return json({});
    }
    const metadata = row("id-WXYZ", body.name, null);
    server.keys = [...server.keys, metadata];
    return json({ key: SECRET, metadata }, 201);
}

async function api(path: string, init: { method?: string; body?: string }) {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body) : null;
    server.calls.push({ method, path, body });
    if (method === "POST") return changeKeys(path, body);
    if (path === KEYS) return json({ keys: server.keys });
    if (path === "/api/dashboard/session")
        return json({ csrf: "csrf-1", timezone: server.timezone });
    if (path === "/api/dashboard/status")
        return json({
            today: "2026-12-28",
            hasData: server.savedLocale !== null,
        });
    if (path.startsWith(TOOL))
        return json({
            structuredContent: {
                tool: path.slice(TOOL.length).split("?")[0],
                locale: server.savedLocale,
            },
            _meta: { note: "kept" },
        });
    return json({});
}

/* ---------------- the page ---------------- */

/** Long enough for every chained request of one step: they all resolve in
 *  microtasks or at once. */
async function settle() {
    for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
}

function buildDocument(locale: SiteLocale = "en") {
    const focus = { active: null as El | null };
    const body = new El("body", focus);
    const place = (tag: string, attrs: Record<string, string>) => {
        const n = new El(tag, focus);
        n.attrs = attrs;
        body.appendChild(n);
        return n;
    };
    place("script", { id: "dash-strings" }).textContent = JSON.stringify({
        locale,
        lang: HTML_LANG[locale],
        strings: DASHBOARD_EN,
    });
    place("main", { id: "main" });
    place("div", { id: "dash-view" });
    const trigger = place("button", { "data-dash-api": "" });
    const create = (tag: string) => new El(tag, focus);
    const document = Object.assign(new Target(), {
        body,
        visibilityState: "visible",
        createElement: create,
        createElementNS: (_ns: string, tag: string) => create(tag),
        createTextNode: (t: string) => new Text(t),
        getElementById: (id: string) =>
            body.all().find((n) => n.attrs.id === id) ?? null,
        // Only ever asked for "[attribute]".
        querySelector: () => null,
        querySelectorAll: (sel: string) =>
            body.all().filter((n) => sel.slice(1, -1) in n.attrs),
    });
    return { document, body, trigger, focus };
}

function runScript(document: object, window: Target) {
    const scope: Record<string, unknown> = {
        window: Object.assign(window, {
            matchMedia: () => ({ matches: false, addEventListener() {} }),
            dispatchEvent() {},
            scrollY: 0,
        }),
        document,
        location: { hash: "", origin: "https://nm.test" },
        history: {},
        localStorage: {},
        navigator: {},
        MutationObserver: class {
            observe() {}
        },
        // The once-a-minute refresh.
        setInterval() {},
        fetch: api,
    };
    new Function(...Object.keys(scope), SCRIPT)(...Object.values(scope));
}

/** The dashboard with its API dialog just opened. */
async function openDialog() {
    const { document, body, trigger, focus } = buildDocument();
    const window = new Target();
    runScript(document, window);
    await settle();
    trigger.fire("click");
    const dialog = body.byTag("dialog")[0]!;
    const button = (label: string) => {
        const found = dialog
            .byTag("button")
            .find((n) => n.label === label && !n.hidden);
        if (!found)
            throw new Error(`no button "${label}" in: ${dialog.textContent}`);
        return found;
    };
    return {
        dialog,
        button,
        fireWindow: (type: string) => void window.fire(type),
        isOpen: () => dialog.open && dialog.isConnected,
        focused: () => (focus.active?.isConnected ? focus.active : null),
        text: () => dialog.textContent,
        /** Whether the secret is anywhere on the page. */
        showsSecret: () =>
            [body, ...body.all()].some((n) =>
                [n.value, n.textContent, ...Object.values(n.attrs)].some((v) =>
                    v.includes(SECRET),
                ),
            ),
        /** Both events a browser sends for Escape; closes when neither is
         *  prevented. True when both were. */
        escape() {
            const key = dialog.fire("keydown", { key: "Escape" });
            const cancel = dialog.fire("cancel");
            if (!key && !cancel) dialog.close();
            return key && cancel;
        },
        /** `detail` is the click count: 2 for a double-click's second. */
        async press(label: string, detail = 1) {
            const b = button(label);
            if (b.disabled) return;
            b.focus();
            b.fire("click", { detail });
            if (b.attrs.type === "submit")
                dialog.byTag("form")[0]!.fire("submit");
            await settle();
        },
        nameKey(value: string) {
            dialog.byTag("input")[0]!.value = value;
        },
    };
}

async function openKeys() {
    const page = await openDialog();
    await page.press(T.title);
    return page;
}

async function openNewKey() {
    const page = await openKeys();
    page.nameKey("Phone");
    await page.press(T.create);
    return page;
}

async function openReference() {
    const page = await openDialog();
    await page.press(T.catalog);
    await page.press(`${T.days}GET /api/v1/days`);
    return page;
}

const REVOKE_USED = `${T.revoke}: Watch · …aaaa`;

/* ---------------- tests ---------------- */

describe("creating a key", () => {
    test("posts the trimmed name with the csrf and shows the key once", async () => {
        const page = await openKeys();
        page.nameKey("   ");
        await page.press(T.create);
        expect(posts()).toEqual([]);
        page.nameKey("  Phone ");
        await page.press(T.create);
        expect(posts()).toEqual([
            {
                method: "POST",
                path: KEYS,
                body: { csrf: "csrf-1", name: "Phone" },
            },
        ]);
        expect(page.dialog.byTag("input")[0]!.value).toBe(SECRET);
        expect(page.focused()?.textContent).toBe(T.once);
        await page.press(T.done);
        expect(page.text()).toContain("Phone · …WXYZ");
        expect(page.showsSecret()).toBe(false);
        expect(posts()).toHaveLength(1);
    });

    test("nothing closes the dialog while the answer is on its way", async () => {
        const answer = holdAnswer();
        const page = await openNewKey();
        expect(page.button(T.close).disabled).toBe(true);
        expect(page.focused()).not.toBeNull();
        expect(page.focused()!.tag).not.toBe("button");
        expect(page.escape()).toBe(true);
        page.fireWindow("hashchange");
        await page.press(T.close);
        expect(page.isOpen()).toBe(true);
        await answer();
        expect(page.showsSecret()).toBe(true);
        expect(page.button(T.close).disabled).toBe(false);
    });

    test("Escape, navigation and a double-click leave the key on screen", async () => {
        const page = await openNewKey();
        expect(page.escape()).toBe(true);
        page.fireWindow("hashchange");
        await page.press(T.done, 2);
        expect(page.isOpen()).toBe(true);
        expect(page.showsSecret()).toBe(true);
    });

    test("× and Done take the key out of the page", async () => {
        for (const label of [T.close, T.done]) {
            const page = await openNewKey();
            expect(page.showsSecret()).toBe(true);
            await page.press(label);
            expect(page.showsSecret()).toBe(false);
            expect(page.isOpen()).toBe(label === T.done);
            // Nothing is held any more.
            if (label === T.done) expect(page.escape()).toBe(false);
        }
    });
});

test("an idle dialog closes on navigation and on Escape", async () => {
    const page = await openKeys();
    page.fireWindow("hashchange");
    expect(page.dialog.isConnected).toBe(false);
    const other = await openKeys();
    expect(other.escape()).toBe(false);
    expect(other.dialog.isConnected).toBe(false);
});

test("a key is revoked only by a deliberate click on the confirmation", async () => {
    const page = await openKeys();
    await page.press(REVOKE_USED);
    expect(page.focused()?.textContent).toBe(
        T.confirm.replace("{name}", "Watch · …aaaa"),
    );
    await page.press(T.revoke, 2);
    expect(posts()).toEqual([]);
    await page.press(T.revoke);
    expect(posts()).toEqual([
        {
            method: "POST",
            path: `${KEYS}/${USED.id}/revoke`,
            body: { csrf: "csrf-1" },
        },
    ]);
    expect(page.text()).not.toContain("Watch");
    expect(page.text()).toContain("Notes");
});

describe("a change that fails", () => {
    const change = {
        create: openNewKey,
        revoke: async () => {
            const page = await openKeys();
            await page.press(REVOKE_USED);
            await page.press(T.revoke);
            return page;
        },
    };
    test.each([
        [409, T.limit, "create"],
        [429, T.wait, "create"],
        [503, T.error, "create"],
        [503, T.error, "revoke"],
    ] as const)("%d says “%s” (%s)", async (status, text, kind) => {
        server.refuse = status;
        const page = await change[kind]();
        const alert = page.dialog.all().find((n) => n.attrs.role === "alert");
        expect(alert?.textContent).toBe(text);
        expect(page.button(T.close).disabled).toBe(false);
        // Try again reads the list; it never repeats the change.
        server.refuse = null;
        const before = keyCalls().length;
        await page.press(RETRY);
        expect(keyCalls().slice(before)).toEqual([
            { method: "GET", path: KEYS, body: null },
        ]);
        expect(page.text()).toContain("Watch · …aaaa");
    });
});

test("the list survives a time zone the browser does not know", async () => {
    server.timezone = "Not/AZone";
    const page = await openKeys();
    const [used, unused] = page.dialog
        .byTag("section")
        .map((n) => n.textContent);
    expect(used).toContain("Watch · …aaaa");
    expect(used).toContain(`${T.used} `);
    expect(used).not.toContain(T.never);
    expect(unused).toContain("Notes · …bbbb");
    expect(unused).toContain(T.never);
});

describe("the endpoint reference", () => {
    const names = (table: El) =>
        table
            .byTag("th")
            .filter((n) => n.attrs.scope === "row")
            .map((n) => n.textContent)
            .sort();
    /** Every property of an object schema, or of any variant of a union. */
    const properties = (schema: any): string[] => {
        const variants: any[] = schema.anyOf ?? [schema];
        const all = variants.flatMap((v) => Object.keys(v.properties));
        return [...new Set(all)].sort();
    };

    test("is read without asking for the keys", async () => {
        await openReference();
        expect(keyCalls()).toEqual([]);
    });

    test("lists the fields and errors of the OpenAPI document", async () => {
        const spec: any = await (
            await createPersonalApi().request("/api/v1/openapi.json")
        ).json();
        const { Day, DailyGoalsWithAlcohol, DaysResponse } =
            spec.components.schemas;
        const { parameters, responses } = spec.paths["/api/v1/days"].get;

        const page = await openReference();
        const [request, top, day, goals, error] = page.dialog.byTag("table");
        expect(names(request!)).toEqual(
            ["Authorization", ...parameters.map((p: any) => p.name)].sort(),
        );
        expect(names(top!)).toEqual(properties(DaysResponse));
        expect(names(day!)).toEqual(properties(Day));
        expect(names(day!)).toContain("alcohol_g");
        expect(names(goals!)).toEqual(properties(DailyGoalsWithAlcohol));
        expect(names(goals!)).toContain("alcohol_g");

        const failures = Object.keys(responses).filter((s) => s !== "200");
        const heading = page.dialog
            .byTag("summary")
            .map((n) => n.textContent)
            .find((t) => t.startsWith("HTTP"));
        expect([...(heading?.match(/\d{3}/g) ?? [])]).toEqual(failures);
        for (const status of failures)
            expect(names(error!)).toEqual(
                properties(
                    responses[status].content["application/json"].schema,
                ),
            );
    });
});

describe("the framed widgets", () => {
    /** The Today view, with every widget frame past its handshake. */
    async function openWidgets(locale: SiteLocale) {
        const { document, body } = buildDocument(locale);
        const window = new Target();
        runScript(document, window);
        await settle();
        const frames = body.byTag("iframe").map((n) => n.contentWindow);
        const say = (source: object, data: object) =>
            void window.fire("message", { source, data });
        for (const frame of frames) {
            say(frame, {
                id: 1,
                method: "ui/initialize",
                params: { appInfo: {}, protocolVersion: "2026-01-26" },
            });
            say(frame, { method: "ui/notifications/initialized" });
        }
        return { frames, say };
    }
    const TOOLS = [
        "get_digest",
        "get_goal_progress",
        "get_nutrition_summary",
        "get_trends",
        "get_weight_trends",
    ];

    // Widgets prefer the result's locale to the host's, and the server fills it
    // with the language saved in chat.
    test.each([...SITE_LOCALES])(
        "speak the page's language, not the one saved in chat: %s",
        async (locale) => {
            server.savedLocale = locale === "de" ? "en" : "de";
            const { frames, say } = await openWidgets(locale);

            const results = frames.map(
                (f) =>
                    f.got.find(
                        (m) => m.method === "ui/notifications/tool-result",
                    )?.params,
            );
            expect(
                results.map((r) => r?.structuredContent.tool).sort(),
            ).toEqual(TOOLS);
            for (const r of results) {
                expect(r.structuredContent.locale).toBe(locale);
                expect(r._meta).toEqual({ note: "kept" });
            }

            // For a user who saved no language, the bridge takes the host's.
            for (const f of frames)
                expect(
                    f.got.find((m) => m.id === 1).result.hostContext.locale,
                ).toBe(HTML_LANG[locale]);

            // A tool a widget runs itself answers in the page's language too.
            for (const [i, name] of TOOLS.entries())
                say(frames[0]!, {
                    id: `call-${i}`,
                    method: "tools/call",
                    params: { name },
                });
            await settle();
            for (const [i, tool] of TOOLS.entries())
                expect(
                    frames[0]!.got.find((m) => m.id === `call-${i}`)?.result,
                ).toEqual({
                    structuredContent: { tool, locale },
                    _meta: { note: "kept" },
                    content: [],
                });
        },
    );
});
