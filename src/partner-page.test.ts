import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { PARTNER_EN } from "./copy/partner.js";

// Runs public/partner.js itself against a fake DOM and a fake API that keeps
// one pairing per account, with the signed-in account changeable under the
// page: what a second tab, a second device or the next person at the computer
// does. Only the DOM the script uses is here.

const SCRIPT = readFileSync(
    new URL("../public/partner.js", import.meta.url),
    "utf8",
);
const S = PARTNER_EN;

type Listener = (e: Record<string, unknown>) => void;

class Text {
    parent: El | null = null;
    constructor(public data: string) {}
    get textContent(): string {
        return this.data;
    }
}

class El {
    parent: El | null = null;
    childNodes: (El | Text)[] = [];
    attrs: Record<string, string> = {};
    listeners: Record<string, Listener[]> = {};
    className = "";
    value = "";
    hidden = false;
    constructor(
        public tag: string,
        private doc: { active: El | null },
    ) {}
    get id() {
        return this.attrs.id ?? "";
    }
    set id(v: string) {
        this.attrs.id = v;
    }
    get firstChild(): El | Text | null {
        return this.childNodes[0] ?? null;
    }
    get textContent(): string {
        return this.childNodes.map((n) => n.textContent).join("");
    }
    set textContent(v: string) {
        this.childNodes = [];
        if (v) this.appendChild(new Text(v));
    }
    setAttribute(k: string, v: string) {
        this.attrs[k] = v;
        if (k === "value") this.value = v;
    }
    removeAttribute(k: string) {
        delete this.attrs[k];
    }
    addEventListener(type: string, fn: Listener) {
        (this.listeners[type] ??= []).push(fn);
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
    focus() {
        this.doc.active = this;
    }
    select() {}
    all(): El[] {
        return this.childNodes.flatMap((n) =>
            n instanceof El ? [n, ...n.all()] : [],
        );
    }
    querySelector(tag: string): El | null {
        return this.all().find((n) => n.tag === tag) ?? null;
    }
}

interface Account {
    partner: { name: string; since: string; isNew: boolean } | null;
    invite: { expiresAt: string } | null;
}

/** The server's side: who the cookie is for, and each account's pairing. */
let server: {
    user: string | null;
    accounts: Record<string, Account>;
    /** What /preview says about the token. */
    preview: string;
    posts: { path: string; user: string; body: Record<string, unknown> }[];
};
const changes = () =>
    server.posts.filter((p) => !["preview", "seen"].includes(p.path));

beforeEach(() => {
    server = {
        user: "ann",
        accounts: {
            ann: { partner: null, invite: null },
            ben: { partner: null, invite: null },
        },
        preview: "ok",
        posts: [],
    };
});

const paired = (name: string, since = "2026-12-01T10:00:00.123456+00:00") => ({
    partner: { name, since, isNew: false },
    invite: null,
});

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status });
const no = (status: number, error: string) =>
    json({ ok: false, error }, status);

function previewReply() {
    if (server.preview === "ok")
        return json({
            ok: true,
            inviterName: "Cleo",
            expiresAt: "2026-12-20T10:00:00Z",
        });
    return no(server.preview === "invalid_invite" ? 404 : 409, server.preview);
}

/** Renames or disconnects the partner, unless the request names another
 *  pairing than the current one: then nothing changes and it returns false. */
function changePartner(
    route: "rename" | "disconnect",
    me: Account,
    body: Record<string, unknown>,
): boolean {
    if (me.partner && me.partner.since !== body.since) return false;
    if (route === "disconnect") me.partner = null;
    else if (me.partner) me.partner.name = String(body.name);
    return true;
}

async function api(path: string, init: { method?: string; body?: string }) {
    if (!server.user) return no(401, "unauthenticated");
    const me = server.accounts[server.user]!;
    const csrf = `csrf-${server.user}`;
    if (path === "/api/dashboard/session") return json({ ok: true, csrf });
    if (init.method !== "POST") return json({ ok: true, ...me });
    const body = JSON.parse(init.body!) as Record<string, unknown>;
    if (body.csrf !== csrf) return no(403, "forbidden");
    const route = path.slice("/api/dashboard/partner/".length);
    server.posts.push({ path: route, user: server.user, body });
    if (route === "preview") return previewReply();
    if (route === "rename" || route === "disconnect") {
        if (!changePartner(route, me, body)) return no(409, "partner_changed");
    }
    if (route === "accept") me.partner = paired("Cleo").partner;
    if (route === "invite") {
        me.invite = { expiresAt: "2026-12-20T10:00:00.500Z" };
        return json({ ok: true, token: "TOKEN", ...me.invite });
    }
    return json({ ok: true });
}

/** Long enough for every chained request of one step: they all resolve in
 *  microtasks or at once. */
async function settle() {
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
}

async function open(hash = "") {
    const focus = { active: null as El | null };
    const root = new El("body", focus);
    const byId = (id: string) => root.all().find((n) => n.id === id) ?? null;
    for (const id of ["partner-strings", "pt-app", "pt-status", "pt-live"]) {
        const n = new El("div", focus);
        n.id = id;
        root.appendChild(n);
    }
    byId("partner-strings")!.textContent = JSON.stringify({
        lang: "en",
        strings: S,
        loginHref: "/dashboard/login?return=partner",
        dashboardHref: "/dashboard",
    });
    const on: Record<string, Listener[]> = {};
    const listen = (type: string, fn: Listener) =>
        void (on[type] ??= []).push(fn);
    const document = {
        visibilityState: "visible",
        getElementById: byId,
        createElement: (tag: string) => new El(tag, focus),
        createTextNode: (t: string) => new Text(t),
        querySelectorAll: () => [],
        addEventListener: listen,
    };
    const location = {
        hash,
        pathname: "/partner",
        search: "",
        origin: "https://nm.test",
    };
    const stored = new Map<string, string>();
    new Function(
        "window",
        "document",
        "location",
        "history",
        "sessionStorage",
        "navigator",
        "fetch",
        SCRIPT,
    )(
        { addEventListener: listen },
        document,
        location,
        { replaceState: () => void (location.hash = "") },
        {
            getItem: (k: string) => stored.get(k) ?? null,
            setItem: (k: string, v: string) => void stored.set(k, v),
            removeItem: (k: string) => void stored.delete(k),
        },
        {},
        api,
    );
    await settle();
    const app = byId("pt-app")!;
    return {
        stored,
        text: () => app.textContent,
        status: () => byId("pt-status")!.textContent,
        fire: (type: string, e: Record<string, unknown> = {}) => {
            for (const fn of on[type] ?? []) fn(e);
        },
        async press(label: string) {
            const b = app
                .all()
                .find((n) => n.tag === "button" && n.textContent === label);
            if (!b)
                throw new Error(`no button "${label}" in: ${app.textContent}`);
            for (const fn of b.listeners.click ?? []) fn({});
            if (b.attrs.type === "submit") {
                let form = b.parent;
                while (form && form.tag !== "form") form = form.parent;
                for (const fn of form!.listeners.submit ?? [])
                    fn({ preventDefault() {} });
            }
            await settle();
        },
        type(value: string) {
            app.querySelector("input")!.value = value;
        },
    };
}

describe("another account signed in since the panel was built", () => {
    test("Disconnect is not carried out on it", async () => {
        server.accounts.ann = paired("Anna");
        server.accounts.ben = paired("Bob");
        const page = await open();
        await page.press(S.disconnect.button);
        server.user = "ben";
        await page.press(S.disconnect.confirm);
        expect(changes()).toEqual([]);
        expect(server.accounts.ben!.partner).not.toBeNull();
        expect(page.text()).toContain("You're planning with Bob");
        expect(page.status()).toBe(S.errors.outdated);
        // Asked again about Bob, it works.
        await page.press(S.disconnect.button);
        await page.press(S.disconnect.confirm);
        expect(changes()).toMatchObject([{ path: "disconnect", user: "ben" }]);
        expect(page.status()).toBe(S.disconnect.done);
    });

    test("Accept is not carried out on it", async () => {
        const page = await open("#invite=t1");
        page.type("Ann");
        server.user = "ben";
        await page.press(S.accept.button);
        expect(changes()).toEqual([]);
        expect(page.status()).toBe(S.errors.outdated);
        page.type("Ben");
        await page.press(S.accept.button);
        expect(changes()).toMatchObject([{ path: "accept", user: "ben" }]);
        expect(page.text()).toContain("You're planning with Cleo");
    });
});

describe("an invite link opened while paired", () => {
    test("a used or own link is forgotten and says nothing", async () => {
        for (const answer of ["invalid_invite", "own_invite"]) {
            server.accounts.ann = paired("Anna");
            server.preview = answer;
            const page = await open("#invite=used");
            expect(page.text()).toContain("You're planning with Anna");
            expect(page.text()).not.toContain(S.paired.inviteTitle);
            expect(page.stored.size).toBe(0);
        }
    });

    test("a live one from someone else is explained and kept", async () => {
        server.accounts.ann = paired("Anna");
        server.preview = "already_paired";
        const page = await open("#invite=live");
        expect(page.text()).toContain(S.paired.inviteTitle);
        expect(page.stored.size).toBe(1);
    });
});

describe("coming back to the tab", () => {
    test("a link replaced on another device is no longer offered", async () => {
        const page = await open();
        page.type("Ann");
        await page.press(S.create.button);
        expect(page.text()).toContain(S.invite.readyTitle);
        // The same invite, written the way the database does.
        server.accounts.ann!.invite = {
            expiresAt: "2026-12-20T10:00:00.5+00:00",
        };
        page.fire("visibilitychange");
        await settle();
        expect(page.text()).toContain(S.invite.readyTitle);
        server.accounts.ann!.invite = { expiresAt: "2026-12-20T11:00:00Z" };
        page.fire("visibilitychange");
        await settle();
        expect(page.text()).toContain(S.invite.waitingTitle);
    });

    test("the paired panel follows the pairing, but not under an open form", async () => {
        server.accounts.ann = paired("Bob");
        const page = await open();
        await page.press(S.disconnect.button);
        server.accounts.ann = paired("Carol", "2026-12-18T10:00:00+00:00");
        page.fire("visibilitychange");
        await settle();
        expect(page.text()).toContain("Disconnect from Bob?");
        // The server refuses what names the earlier pairing.
        await page.press(S.disconnect.confirm);
        expect(server.accounts.ann.partner?.name).toBe("Carol");
        expect(page.text()).toContain("You're planning with Carol");
        expect(page.status()).toBe(S.errors.outdated);
        server.accounts.ann = { partner: null, invite: null };
        page.fire("visibilitychange");
        await settle();
        expect(page.text()).toContain(S.create.title);
    });
});

test("a page restored by Back after a sign-out shows nothing it held", async () => {
    server.accounts.ann = paired("Anna");
    const page = await open();
    server.user = null;
    page.fire("pageshow", { persisted: false });
    expect(page.text()).toContain("Anna");
    page.fire("pageshow", { persisted: true });
    expect(page.text()).not.toContain("Anna");
    await settle();
    expect(page.text()).toContain(S.signedOut.title);
});
