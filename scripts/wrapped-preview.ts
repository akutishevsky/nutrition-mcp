// Local preview of Nutrition Wrapped, with fixture stats and no Supabase.
//
//   bun run scripts/gen-wrapped.ts   # the page itself is the generated file
//   bun run wrapped:preview          # then open http://localhost:8789/wrapped
//
// Serves the generated public/wrapped.html (and public/{locale}/wrapped.html)
// with the route CSP production sends (the site CSP plus blob: in img-src,
// for the share picture's preview), the static assets it loads, and a FAKE
// GET /api/dashboard/wrapped. Pick a state with the page's own query string,
// which wrapped.js forwards to the API on localhost only (it is also read
// off the Referer):
//
//   ?state=ok         a rich, realistic year (default)
//   ?state=partial    the same, as a year still in progress
//   ?state=notenough  9 logged days: the "not enough yet" panel
//   ?state=401        signed out: the teaser stays
//   ?state=503        the friendly error with Try again
//   ?state=429        rate limited
//   ?state=closed     9 logged days in a year that has ended
//   ?state=flaky-ID   503 first, then the rich year (Try again works); one
//                     counter per ID, so pick a fresh ID per run
//   ?state=gone-ID    503 first, then 401 (Try again lands on the teaser)
//
// ?year=YYYY is answered 400 bad_request unless it is this year or last
// year (server clock), e.g. /wrapped?year=2024 exercises wrapped.js's
// fall back to the default year (1999 is dropped by wrapped.js up front).
//
// Add ?card=1 to show the finished share picture full-screen (wrapped.js
// honours it on localhost only), for screenshots; ?cardfail=1 makes the
// first drawing fail. Nothing here is served by the production app;
// scripts/ is dev-only.

import { LOCALES } from "../src/routes.js";

const PORT = Number(process.env.WRAPPED_PREVIEW_PORT ?? 8789);

// Copied from the site CSP in src/index.ts (do not import it: importing
// src/index.ts boots the app), with blob: added to img-src as the /wrapped
// route does.
const WRAPPED_CSP =
    "default-src 'self'; script-src 'self' 'unsafe-inline' https://www.googletagmanager.com https://*.clarity.ms; connect-src 'self' https://www.google-analytics.com https://*.google-analytics.com https://*.analytics.google.com https://analytics.google.com https://www.google.com https://*.googletagmanager.com https://*.clarity.ms https://c.bing.com; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://fonts.googleapis.com; font-src https://fonts.gstatic.com https://cdn.jsdelivr.net; img-src 'self' blob: https://www.googletagmanager.com https://*.clarity.ms https://c.bing.com; frame-src 'self'; frame-ancestors 'none'";

type State = "ok" | "partial" | "notenough" | "closed" | "401" | "503" | "429";
const STATES: State[] = [
    "ok",
    "partial",
    "notenough",
    "closed",
    "401",
    "503",
    "429",
];
/** Requests seen per flaky-/gone- ID. */
const attempts = new Map<string, number>();

function months(year: number, through: number, goals: boolean) {
    const logged = [26, 24, 29, 27, 30, 25, 22, 28, 29, 31, 27, 24];
    const goal = [15, 14, 19, 18, 21, 16, 12, 17, 20, 23, 18, 15];
    const out = [];
    for (let m = 1; m <= through; m++)
        out.push({
            month: `${year}-${String(m).padStart(2, "0")}`,
            logged_days: logged[m - 1]!,
            goal_days: goals ? goal[m - 1]! : null,
        });
    return out;
}

function stats(state: State) {
    const year = state === "closed" ? 2025 : 2026;
    if (state === "notenough" || state === "closed")
        return {
            v: 1,
            year,
            start: `${year}-01-01`,
            end: state === "closed" ? `${year}-12-31` : `${year}-12-06`,
            partial: state !== "closed",
            enough: false,
            min_days: 14,
            logged_days: 9,
            meals: 23,
            longest_streak: 4,
            totals: {
                calories: 17400,
                protein_g: 820,
                carbs_g: 2100,
                fat_g: 610,
                water_ml: 14500,
                caffeine_mg: null,
                fiber_g: null,
            },
            per_day: { calories: 1933, protein_g: 91 },
            top_foods: [],
            common_hour: 13,
            busiest_weekday: 2,
            months: months(year, 12, false).map((m) => ({
                ...m,
                logged_days: m.month.endsWith("11") ? 9 : 0,
            })),
            best_month: `${year}-11`,
            goal_days: null,
            weight: null,
            weight_unit: "kg",
            first_meal: {
                date: `${year}-11-18`,
                description: "Oatmeal with banana",
            },
        };
    const partial = state === "partial";
    const through = partial ? 12 : 12;
    const m = months(year, through, true);
    const logged = m.reduce((s, x) => s + x.logged_days, 0);
    const goal = m.reduce((s, x) => s + (x.goal_days ?? 0), 0);
    return {
        v: 1,
        year,
        start: `${year}-01-01`,
        end: partial ? `${year}-12-06` : `${year}-12-31`,
        partial,
        enough: true,
        min_days: 14,
        logged_days: logged,
        meals: 1046,
        longest_streak: 41,
        totals: {
            calories: 692480,
            protein_g: 38240,
            carbs_g: 74310,
            fat_g: 24880,
            water_ml: 712500,
            caffeine_mg: 118750,
            fiber_g: 8420,
        },
        per_day: {
            calories: Math.round(692480 / logged),
            protein_g: Math.round(38240 / logged),
        },
        top_foods: [
            // Long on purpose: the share picture has to fit it.
            {
                name: "Greek yogurt with honey, toasted walnuts, blueberries and a spoon of granola",
                count: 142,
            },
            { name: "Chicken & rice bowl", count: 96 },
            { name: "Flat white", count: 88 },
            { name: "Overnight oats", count: 61 },
            { name: "Salmon, potatoes & salad", count: 37 },
        ],
        common_hour: 13,
        busiest_weekday: 6,
        months: m,
        best_month: `${year}-10`,
        goal_days: goal,
        weight: { start_g: 81600, end_g: 78300, change_g: -3300 },
        weight_unit: "kg",
        first_meal: {
            date: `${year}-01-02`,
            description: "Scrambled eggs on sourdough toast",
        },
    };
}

const JSON_HEADERS = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "private, no-store",
};
const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });

function rawState(req: Request, url: URL): string {
    let s = url.searchParams.get("state");
    if (!s) {
        try {
            const ref = req.headers.get("referer");
            if (ref) s = new URL(ref).searchParams.get("state");
        } catch {}
    }
    return s ?? "";
}

function stateOf(req: Request, url: URL): State {
    const s = rawState(req, url);
    const flaky = s.match(/^(flaky|gone)-[\w-]+$/);
    if (flaky) {
        const n = (attempts.get(s) ?? 0) + 1;
        attempts.set(s, n);
        if (n === 1) return "503";
        return flaky[1] === "gone" ? "401" : "ok";
    }
    return (STATES as string[]).includes(s) ? (s as State) : "ok";
}

async function api(req: Request, url: URL): Promise<Response> {
    // Like the real route: only this year and last year (here by the
    // server clock, not a user timezone) are on offer.
    const year = url.searchParams.get("year");
    if (year !== null) {
        const now = new Date().getFullYear();
        if (!/^\d{4}$/.test(year) || (+year !== now && +year !== now - 1)) {
            await Bun.sleep(250);
            return json(
                {
                    ok: false,
                    error: "bad_request",
                    message: `Wrapped covers ${now - 1} and ${now} only.`,
                },
                400,
            );
        }
    }
    const state = stateOf(req, url);
    // ?state=flaky-… answers its retry slowly (4 s), so the loading panel shows.
    const raw = rawState(req, url);
    await Bun.sleep(
        /^flaky-/.test(raw) ? (attempts.get(raw) === 1 ? 250 : 4000) : 250,
    );
    if (state === "401")
        return json(
            { ok: false, error: "unauthenticated", message: "Sign in." },
            401,
        );
    if (state === "503")
        return json(
            {
                ok: false,
                error: "unavailable",
                message: "Try again in a moment.",
                ref: "0badc0de",
            },
            503,
        );
    if (state === "429")
        return json(
            { ok: false, error: "rate_limited", message: "Slow down." },
            429,
        );
    const s = stats(state);
    return json({ ok: true, year: s.year, timezone: "Europe/Kyiv", stats: s });
}

const TYPES: Record<string, string> = {
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".ico": "image/x-icon",
    ".svg": "image/svg+xml",
    ".png": "image/png",
};

Bun.serve({
    port: PORT,
    hostname: "localhost",
    idleTimeout: 0,
    async fetch(req) {
        const url = new URL(req.url);
        const path = url.pathname;
        if (path === "/") return Response.redirect("/wrapped", 302);
        // A phone-sized frame around a page (desktop browsers, headless
        // included, refuse windows narrower than ~500px):
        //   /__phone?src=/wrapped%3Fstate%3Dok&w=390&h=844
        // &click=<CSS selector>&at=<ms> clicks that element inside the
        // frame (same origin) once, `at` ms after the frame loads, e.g. a
        // panel's Try again button.
        if (path === "/__phone") {
            const src = url.searchParams.get("src") ?? "/wrapped";
            const w = Number(url.searchParams.get("w") ?? 390);
            const h = Number(url.searchParams.get("h") ?? 844);
            const safe = src.startsWith("/")
                ? src.replace(/"/g, "")
                : "/wrapped";
            const click = url.searchParams.get("click");
            const at = Number(url.searchParams.get("at") ?? 1500);
            let script = click
                ? `<script>document.querySelector("iframe").addEventListener("load",function(){var f=this;setTimeout(function(){var b=f.contentDocument.querySelector(${JSON.stringify(click).replace(/</g, "\\u003c")});if(b)b.click();},${at});},{once:true});</script>`
                : "";
            // &loc=1 writes the frame's address and whether the story is
            // open into <output id="frame-loc"> (below the frame), `at` ms
            // after load, for --dump-dom checks.
            if (url.searchParams.get("loc") === "1")
                script += `<script>document.querySelector("iframe").addEventListener("load",function(){var f=this;setTimeout(function(){var l=f.contentWindow.location,s=f.contentDocument.getElementById("wr-story");document.getElementById("frame-loc").textContent=l.pathname+l.search+l.hash+" story="+(s&&!s.hidden?"open":"closed");},${at});},{once:true});</script><output id="frame-loc"></output>`;
            return new Response(
                `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#000}iframe{display:block;border:0;width:${w}px;height:${h}px}</style><iframe src="${safe}"></iframe>${script}`,
                { headers: { "content-type": "text/html; charset=utf-8" } },
            );
        }
        let file: string | null = null;
        if (path === "/wrapped") file = "./public/wrapped.html";
        const m = path.match(/^\/([a-z]{2})\/wrapped$/);
        if (m && (LOCALES as readonly string[]).includes(m[1]!))
            file = `./public/${m[1]}/wrapped.html`;
        if (file) {
            const f = Bun.file(file);
            if (!(await f.exists()))
                return new Response(
                    "Run `bun run scripts/gen-wrapped.ts` first.",
                    { status: 500 },
                );
            return new Response(f, {
                headers: {
                    "content-type": "text/html; charset=utf-8",
                    "cache-control": "no-store",
                    // Inside /__phone only, let the preview frame it.
                    "content-security-policy":
                        req.headers.get("sec-fetch-dest") === "iframe"
                            ? WRAPPED_CSP.replace(
                                  "frame-ancestors 'none'",
                                  "frame-ancestors 'self'",
                              )
                            : WRAPPED_CSP,
                },
            });
        }
        if (path === "/api/dashboard/wrapped") return api(req, url);
        if (path === "/api/github-stars") return json({ stars: 128 });
        if (path === "/api/stats")
            return json({ ok: true, users: 0, meals: 0 });
        if (path === "/dashboard/login" || path.endsWith("/dashboard"))
            return new Response(
                `<!doctype html><meta charset="utf-8"><title>Preview</title><p style="font:16px system-ui;padding:40px">Preview: ${path}${url.search}. <a href="/wrapped">Back</a></p>`,
                { headers: { "content-type": "text/html; charset=utf-8" } },
            );
        const ext = path.slice(path.lastIndexOf("."));
        if (/^\/[\w.-]+$/.test(path) && TYPES[ext]) {
            const f = Bun.file(`./public${path}`);
            if (await f.exists())
                return new Response(f, {
                    headers: {
                        "content-type": TYPES[ext]!,
                        "cache-control": "no-store",
                    },
                });
        }
        return new Response("not found", { status: 404 });
    },
});

console.log(`wrapped preview on http://localhost:${PORT}/wrapped`);
console.log(
    `states: ${STATES.map((s) => `?state=${s}`).join(" ")} (+ &card=1)`,
);
