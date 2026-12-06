/* nutrition-mcp — Nutrition Wrapped (/wrapped).
   The page (scripts/gen-wrapped.ts) is one static, indexable page with a
   signed-out teaser. This file asks GET /api/dashboard/wrapped with the
   session cookie: a 401 leaves the teaser as it is (never a redirect), a 200
   hides it and plays the year as a full-screen, snap-scrolling story, then
   draws the share picture on a <canvas> in the browser.

   Rules this file keeps (the same as public/dashboard.js):
   - No innerHTML with data, ever: every node is built with createElement and
     filled with textContent. No eval, no dependencies.
   - Every string comes from the page's #wrapped-strings JSON (one file,
     ten locales); numbers, months, weekdays and hours come from Intl.
   - The share picture uses one fixed palette, never the page theme, and
     names the site with location.host, never a hard-coded domain. */
(function () {
    "use strict";

    var cfgEl = document.getElementById("wrapped-strings");
    var teaser = document.getElementById("wr-teaser");
    var app = document.getElementById("wr-app");
    var story = document.getElementById("wr-story");
    if (!cfgEl || !teaser || !app || !story) return;
    // <main> is its own stacking context (z-index: 1, under the footer), so
    // the full-screen story lives directly in <body>.
    document.body.appendChild(story);
    var CFG = JSON.parse(cfgEl.textContent || "{}");
    var S = CFG.strings;
    var LANG = CFG.lang || CFG.locale || "en";
    var DASH = CFG.dashboardHref || "/dashboard";
    var UA = navigator.userAgent || "";
    var REDUCED = false;
    try {
        REDUCED = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch (e) {}
    var LOCAL =
        location.hostname === "localhost" || location.hostname === "127.0.0.1";
    var params = new URLSearchParams(location.search);

    /* ------------------------------------------------------------------ */
    /* helpers                                                              */
    /* ------------------------------------------------------------------ */

    function el(tag, attrs, kids) {
        var n = document.createElement(tag);
        if (attrs) {
            Object.keys(attrs).forEach(function (k) {
                var v = attrs[k];
                if (v == null || v === false) return;
                if (k === "class") n.className = v;
                else if (k === "text") n.textContent = v;
                else if (k === "style") n.setAttribute("style", v);
                else if (k === "on")
                    Object.keys(v).forEach(function (ev) {
                        n.addEventListener(ev, v[ev]);
                    });
                else n.setAttribute(k, v === true ? "" : String(v));
            });
        }
        add(n, kids);
        return n;
    }
    function add(n, kids) {
        if (kids == null || kids === false) return n;
        if (!Array.isArray(kids)) kids = [kids];
        kids.forEach(function (k) {
            if (k == null || k === false) return;
            if (Array.isArray(k)) add(n, k);
            else if (typeof k === "string" || typeof k === "number")
                n.appendChild(document.createTextNode(String(k)));
            else n.appendChild(k);
        });
        return n;
    }
    function clear(n) {
        while (n.firstChild) n.removeChild(n.firstChild);
        return n;
    }
    function fill(str, vars) {
        return String(str).replace(/\{(\w+)\}/g, function (m, k) {
            return vars && vars[k] != null ? String(vars[k]) : m;
        });
    }
    var pluralRules = null;
    try {
        pluralRules = new Intl.PluralRules(LANG);
    } catch (e) {}
    function plural(forms, n, vars) {
        // A plain string (an older translation) is used for every count.
        if (typeof forms === "string") return fill(forms, vars);
        var cat = pluralRules ? pluralRules.select(n) : "other";
        return fill(forms[cat] || forms.other, vars);
    }
    /** Every form of a PluralForms, for font loading. */
    function allForms(forms) {
        if (typeof forms === "string") return forms;
        return Object.keys(forms)
            .map(function (k) {
                return forms[k];
            })
            .join(" ");
    }
    /** Locale-aware uppercase (Turkish i → İ, not I). */
    function upper(s) {
        try {
            return String(s).toLocaleUpperCase(LANG);
        } catch (e) {
            return String(s).toUpperCase();
        }
    }
    var numFmts = {};
    function num(n, digits) {
        var d = digits || 0;
        if (!numFmts[d])
            numFmts[d] = new Intl.NumberFormat(LANG, {
                minimumFractionDigits: d,
                maximumFractionDigits: d,
            });
        return numFmts[d].format(n);
    }
    function compact(n) {
        if (Math.abs(n) < 100000) return num(n);
        try {
            return new Intl.NumberFormat(LANG, {
                notation: "compact",
                maximumFractionDigits: 1,
            }).format(n);
        } catch (e) {
            return num(n);
        }
    }
    function signed(n, digits) {
        var s = num(Math.abs(n), digits);
        if (n > 0) return "+" + s;
        if (n < 0) return "−" + s;
        return s;
    }
    /** A YYYY-MM-DD or YYYY-MM string as a UTC Date (no timezone drift). */
    function utc(s) {
        var p = s.split("-");
        return new Date(
            Date.UTC(+p[0], (+p[1] || 1) - 1, +p[2] || 1, 12, 0, 0),
        );
    }
    function fmtDate(s, opts) {
        var o = { timeZone: "UTC" };
        Object.keys(opts).forEach(function (k) {
            o[k] = opts[k];
        });
        try {
            return new Intl.DateTimeFormat(LANG, o).format(utc(s));
        } catch (e) {
            return s;
        }
    }
    function fmtHour(h) {
        try {
            return new Intl.DateTimeFormat(LANG, { hour: "numeric" }).format(
                new Date(2001, 0, 1, h, 0, 0),
            );
        } catch (e) {
            return String(h) + ":00";
        }
    }
    function fmtWeekday(wd) {
        // 2023-01-01 was a Sunday, so day 1 + wd is weekday wd (0 = Sun).
        try {
            return new Intl.DateTimeFormat(LANG, {
                weekday: "long",
                timeZone: "UTC",
            }).format(new Date(Date.UTC(2023, 0, 1 + wd, 12)));
        } catch (e) {
            return String(wd);
        }
    }
    function faIcon(name) {
        return el("i", { class: "fa-solid " + name, "aria-hidden": "true" });
    }
    function vh(text) {
        return el("span", { class: "vh", text: text });
    }

    /* ------------------------------------------------------------------ */
    /* signed-out teaser bits                                               */
    /* ------------------------------------------------------------------ */

    // In-app browsers (Instagram, Facebook, TikTok, …) often block Google
    // sign-in and saving pictures. Google's own app (GSA) is a full browser.
    var IN_APP =
        /Instagram|FBAN|FBAV|FB_IAB|Telegram|\bLine\/|MicroMessenger|Twitter|LinkedInApp|Snapchat|TikTok|musical_ly|BytedanceWebview/i.test(
            UA,
        );
    var IOS =
        /iPad|iPhone|iPod/.test(UA) ||
        (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    if (IN_APP) {
        var hint = document.getElementById("wr-inapp");
        if (hint) hint.hidden = false;
    }
    var signIn = document.getElementById("wr-signin");
    if (signIn && CFG.loginHref) signIn.setAttribute("href", CFG.loginHref);

    var statusEl = document.getElementById("wr-status");
    var statusTimer = null;
    function showLoading() {
        if (!statusEl) return;
        statusTimer = setTimeout(function () {
            clear(statusEl);
            add(statusEl, [
                el("span", { class: "nm-pulse-dot", "aria-hidden": "true" }),
                S.loading,
            ]);
            statusEl.hidden = false;
        }, 350);
    }
    function hideLoading() {
        if (statusTimer) clearTimeout(statusTimer);
        statusTimer = null;
        if (statusEl) {
            statusEl.hidden = true;
            clear(statusEl);
        }
    }

    /* ------------------------------------------------------------------ */
    /* panels in #wr-app                                                    */
    /* ------------------------------------------------------------------ */

    function panel(tint, kids) {
        clear(app);
        var card = el("section", { class: "nm-card wr-panel" }, [
            el("span", {
                class: "nm-blob nm-c-" + tint,
                "aria-hidden": "true",
            }),
            kids,
        ]);
        app.appendChild(card);
        return card;
    }

    function showError(status) {
        teaser.hidden = true;
        var msg =
            status === 429
                ? S.error.rateLimited
                : status === 503
                  ? S.error.unavailable
                  : S.error.generic;
        panel("cal", [
            el("h1", { text: S.error.title }),
            el("p", { text: msg }),
            el("div", { class: "wr-panel-actions" }, [
                el(
                    "button",
                    {
                        type: "button",
                        class: "nm-btn nm-btn-ink",
                        on: {
                            click: function () {
                                showRetrying();
                                load(true);
                            },
                        },
                    },
                    [faIcon("fa-rotate-right"), S.error.retry],
                ),
                el("a", {
                    class: "nm-btn nm-btn-glass",
                    href: DASH,
                    text: S.notEnough.dashboard,
                }),
            ]),
        ]);
    }

    /** The panel shown while a retry loads (the teaser, and with it the
     * teaser's own status line, is hidden by then). */
    function showRetrying() {
        var card = panel("cal", [
            el("p", { class: "wr-status", role: "status" }, [
                el("span", { class: "nm-pulse-dot", "aria-hidden": "true" }),
                S.loading,
            ]),
        ]);
        card.setAttribute("aria-busy", "true");
    }

    function showNotEnough(st) {
        teaser.hidden = true;
        var closed = !st.partial;
        var forms = (closed && S.notEnough.bodyClosed) || S.notEnough.body;
        var hint =
            closed && S.notEnough.hintClosed
                ? fill(S.notEnough.hintClosed, { nextYear: st.year + 1 })
                : S.notEnough.hint;
        var pct = Math.min(
            100,
            Math.round((st.logged_days / Math.max(1, st.min_days)) * 100),
        );
        panel("car", [
            el("h1", { text: S.notEnough.title }),
            el("p", {
                text: plural(forms, st.logged_days, {
                    days: num(st.logged_days),
                    min: num(st.min_days),
                    year: st.year,
                }),
            }),
            el(
                "div",
                {
                    class: "wr-meter",
                    role: "img",
                    "aria-label":
                        num(st.logged_days) + " / " + num(st.min_days),
                },
                el("span", { style: "width:" + Math.max(4, pct) + "%" }),
            ),
            el("p", { text: hint }),
            el("a", {
                class: "nm-btn nm-btn-acc",
                href: DASH,
                text: S.notEnough.dashboard,
            }),
        ]);
    }

    function showDone() {
        panel("pro", [
            el("h1", { text: S.done.title }),
            el("p", { text: S.done.lead }),
            el("div", { class: "wr-panel-actions" }, [
                el(
                    "button",
                    {
                        type: "button",
                        class: "nm-btn nm-btn-acc",
                        on: {
                            click: function () {
                                clear(app);
                                openStory(0);
                            },
                        },
                    },
                    [faIcon("fa-play"), S.done.replay],
                ),
                el("a", {
                    class: "nm-btn nm-btn-glass",
                    href: DASH,
                    text: S.done.dashboard,
                }),
            ]),
        ]);
    }

    /* ------------------------------------------------------------------ */
    /* the story                                                            */
    /* ------------------------------------------------------------------ */

    var DATA = null;
    var screens = [];
    var dots = [];
    var current = 0;
    var observer = null;
    var counters = [];

    /** A big number that counts up the first time its screen is seen. The
     * final value is in a visually hidden twin for screen readers. */
    function bigNumber(value, digits, cls, unit) {
        var shown = el("span", { "aria-hidden": "true", text: num(0, digits) });
        var p = el("p", { class: "wr-big wr-anim " + (cls || "") }, [
            shown,
            unit
                ? el("span", {
                      class: "wr-unit",
                      "aria-hidden": "true",
                      text: unit,
                  })
                : null,
            vh(num(value, digits) + (unit ? " " + unit : "")),
        ]);
        counters.push({ node: shown, value: value, digits: digits || 0 });
        shown.setAttribute("data-count", String(counters.length - 1));
        return p;
    }
    function bigText(text, cls) {
        return el("p", { class: "wr-big wr-anim " + (cls || ""), text: text });
    }
    function runCounters(screen) {
        var nodes = screen.querySelectorAll("[data-count]");
        Array.prototype.forEach.call(nodes, function (node) {
            var c = counters[+node.getAttribute("data-count")];
            if (!c || c.done) return;
            c.done = true;
            if (REDUCED || !window.requestAnimationFrame) {
                node.textContent = num(c.value, c.digits);
                return;
            }
            var start = null;
            var dur = 1100;
            function step(t) {
                if (start === null) start = t;
                var k = Math.min(1, (t - start) / dur);
                var e = 1 - Math.pow(1 - k, 3);
                var v = c.value * e;
                node.textContent = num(c.digits ? v : Math.round(v), c.digits);
                if (k < 1) requestAnimationFrame(step);
                else node.textContent = num(c.value, c.digits);
            }
            requestAnimationFrame(step);
        });
    }

    /** Stagger index for the entrance animation. */
    function anim(node, i) {
        node.classList.add("wr-anim");
        node.style.setProperty("--i", String(i));
        return node;
    }
    function stagger(nodes) {
        var i = 0;
        nodes.forEach(function (n) {
            if (n) anim(n, i++);
        });
        return nodes;
    }

    function screen(tone, labelledText, kids) {
        var s = el(
            "section",
            {
                class: "wr-screen",
                "data-tone": tone,
                "aria-label": labelledText,
            },
            [
                el("span", { class: "wr-orb", "aria-hidden": "true" }),
                el("div", { class: "wr-inner" }, stagger(kids)),
            ],
        );
        return s;
    }

    function weightIn(g, unit) {
        return unit === "lb" ? g / 453.59237 : g / 1000;
    }

    function buildScreens(d) {
        var st = d.stats;
        var year = st.year;
        var out = [];
        var T = S.totals;

        // 1. intro
        out.push(
            screen(
                "intro",
                fill(st.partial ? S.intro.titlePartial : S.intro.title, {
                    year: year,
                }),
                [
                    el("p", { class: "wr-eyebrow", text: S.intro.eyebrow }),
                    el("p", {
                        class: "wr-big wr-year",
                        "aria-hidden": "true",
                        text: String(year),
                    }),
                    el("h2", {
                        class: "wr-label",
                        text: fill(
                            st.partial ? S.intro.titlePartial : S.intro.title,
                            { year: year },
                        ),
                    }),
                    el("p", {
                        class: "wr-sub",
                        text: st.partial ? S.intro.leadPartial : S.intro.lead,
                    }),
                    el("span", { class: "wr-hint" }, [
                        faIcon("fa-hand-pointer"),
                        S.story.advanceHint,
                    ]),
                ],
            ),
        );

        // 2. days logged + streak
        var dayKids = [
            el("p", { class: "wr-eyebrow", text: S.days.eyebrow }),
            bigNumber(st.logged_days),
            el("p", {
                class: "wr-label",
                text: plural(S.days.label, st.logged_days),
            }),
        ];
        if (st.longest_streak > 0)
            dayKids.push(
                el("p", { class: "wr-chip" }, [
                    faIcon("fa-fire"),
                    plural(S.days.streak, st.longest_streak, {
                        n: num(st.longest_streak),
                    }),
                ]),
            );
        if (st.best_month)
            dayKids.push(
                el("p", {
                    class: "wr-sub",
                    text: fill(S.days.bestMonth, {
                        month: fmtDate(st.best_month, { month: "long" }),
                    }),
                }),
            );
        out.push(
            screen(
                "days",
                plural(S.days.label, st.logged_days) +
                    ": " +
                    num(st.logged_days),
                dayKids,
            ),
        );

        // 3. meals + first meal
        var mealKids = [
            el("p", { class: "wr-eyebrow", text: S.meals.eyebrow }),
            bigNumber(st.meals, 0, st.meals >= 10000 ? "wr-big-md" : ""),
            el("p", {
                class: "wr-label",
                text: plural(S.meals.label, st.meals),
            }),
        ];
        if (st.logged_days > 0)
            mealKids.push(
                el("p", { class: "wr-chip" }, [
                    faIcon("fa-utensils"),
                    fill(S.meals.perDay, {
                        n: num(st.meals / st.logged_days, 1),
                    }),
                ]),
            );
        if (st.first_meal) {
            var parts = S.meals.first.split(/(\{description\}|\{date\})/);
            mealKids.push(
                el(
                    "p",
                    { class: "wr-quote" },
                    parts.map(function (p) {
                        if (p === "{description}")
                            return el("b", { text: st.first_meal.description });
                        if (p === "{date}")
                            return fmtDate(st.first_meal.date, {
                                day: "numeric",
                                month: "long",
                            });
                        return p;
                    }),
                ),
            );
        }
        out.push(
            screen(
                "meals",
                plural(S.meals.label, st.meals) + ": " + num(st.meals),
                mealKids,
            ),
        );

        // 4. totals
        var tt = st.totals;
        var tiles = [];
        function tile(value, unit, label, color) {
            tiles.push(
                el(
                    "div",
                    { class: "wr-tile", style: "--t:var(" + color + ")" },
                    [
                        el("b", {}, [
                            value,
                            unit ? el("small", { text: unit }) : null,
                        ]),
                        el("span", { text: label }),
                    ],
                ),
            );
        }
        function mass(g) {
            return g >= 10000
                ? { v: num(g / 1000, g >= 100000 ? 0 : 1), u: T.kg }
                : { v: num(g), u: T.g };
        }
        var pr = mass(tt.protein_g);
        tile(pr.v, pr.u, T.protein, "--w-pro");
        var ca = mass(tt.carbs_g);
        tile(ca.v, ca.u, T.carbs, "--w-car");
        var fa = mass(tt.fat_g);
        tile(fa.v, fa.u, T.fat, "--w-fat");
        tile(
            num(tt.water_ml / 1000, tt.water_ml >= 100000 ? 0 : 1),
            T.liters,
            T.water,
            "--w-wat",
        );
        if (tt.fiber_g != null) {
            var fi = mass(tt.fiber_g);
            tile(fi.v, fi.u, T.fiber, "--w-fib");
        }
        var coffee = null;
        if (tt.caffeine_mg != null && tt.caffeine_mg > 0) {
            var cg = tt.caffeine_mg / 1000;
            tile(num(cg, cg < 100 ? 1 : 0), T.g, T.caffeine, "--w-caf");
            var cups = Math.max(1, Math.round(tt.caffeine_mg / 95));
            coffee = el("p", { class: "wr-chip" }, [
                faIcon("fa-mug-hot"),
                plural(T.coffee, cups, { n: num(cups) }),
            ]);
        }
        var totalKids = [
            el("p", { class: "wr-eyebrow", text: S.totals.eyebrow }),
            bigNumber(
                tt.calories,
                0,
                tt.calories >= 1000000 ? "wr-big-sm" : "wr-big-md",
            ),
            el("p", { class: "wr-label", text: T.caloriesLabel }),
            el("div", { class: "wr-tiles" }, tiles),
            coffee,
        ];
        if (st.per_day && st.per_day.calories != null)
            totalKids.push(
                el("p", {
                    class: "wr-sub",
                    text: fill(T.perDay, {
                        kcal: num(st.per_day.calories),
                        protein: num(st.per_day.protein_g || 0),
                    }),
                }),
            );
        out.push(screen("totals", T.caloriesLabel, totalKids));

        // 5. top foods
        if (st.top_foods && st.top_foods.length) {
            out.push(
                screen("foods", S.topFoods.title, [
                    el("p", { class: "wr-eyebrow", text: S.topFoods.eyebrow }),
                    el("h2", { class: "wr-title", text: S.topFoods.title }),
                    el(
                        "ol",
                        { class: "wr-list" },
                        st.top_foods.map(function (f, i) {
                            return el("li", {}, [
                                el("span", {
                                    class: "wr-rank",
                                    "aria-hidden": "true",
                                    text: String(i + 1),
                                }),
                                el("span", { class: "wr-food", text: f.name }),
                                el("span", {
                                    class: "wr-count",
                                    text: plural(S.topFoods.times, f.count, {
                                        n: num(f.count),
                                    }),
                                }),
                            ]);
                        }),
                    ),
                ]),
            );
        }

        // 6. habits
        if (st.common_hour != null || st.busiest_weekday != null) {
            var hTiles = [];
            if (st.common_hour != null)
                hTiles.push(
                    el(
                        "div",
                        {
                            class: "wr-tile wr-tile-lg",
                            style: "--t:var(--w-wat)",
                        },
                        [
                            el("span", { text: S.habits.hourLabel }),
                            el("b", { text: fmtHour(st.common_hour) }),
                        ],
                    ),
                );
            if (st.busiest_weekday != null)
                hTiles.push(
                    el(
                        "div",
                        {
                            class: "wr-tile wr-tile-lg",
                            style: "--t:var(--w-ink)",
                        },
                        [
                            el("span", { text: S.habits.weekdayLabel }),
                            el("b", { text: fmtWeekday(st.busiest_weekday) }),
                        ],
                    ),
                );
            out.push(
                screen("habits", S.habits.title, [
                    el("p", { class: "wr-eyebrow", text: S.habits.eyebrow }),
                    el("h2", { class: "wr-title", text: S.habits.title }),
                    el(
                        "div",
                        {
                            class: "wr-tiles",
                            style: "grid-template-columns:1fr",
                        },
                        hTiles,
                    ),
                    el("p", { class: "wr-sub", text: S.habits.note }),
                ]),
            );
        }

        // 7. goals + months
        if (st.goal_days != null) {
            var max = 1;
            (st.months || []).forEach(function (m) {
                if (m.logged_days > max) max = m.logged_days;
            });
            var bars = el(
                "div",
                { class: "wr-bars", "aria-hidden": "true" },
                (st.months || []).map(function (m, i) {
                    var col = el(
                        "div",
                        {
                            class: "wr-bar-col",
                            "data-best": m.month === st.best_month,
                        },
                        [
                            el("span", {
                                class: "wr-bar-fill",
                                style:
                                    "height:" +
                                    Math.max(3, (m.logged_days / max) * 100) +
                                    "%;--i:" +
                                    i,
                            }),
                            el("span", {
                                class: "wr-bar-m",
                                text: fmtDate(m.month, { month: "narrow" }),
                            }),
                        ],
                    );
                    return col;
                }),
            );
            var goalKids = [
                el("p", { class: "wr-eyebrow", text: S.goals.eyebrow }),
                bigNumber(st.goal_days),
                el("p", {
                    class: "wr-label",
                    text: plural(S.goals.label, st.goal_days),
                }),
            ];
            if (st.logged_days > 0)
                goalKids.push(
                    el("p", { class: "wr-chip" }, [
                        faIcon("fa-bullseye"),
                        fill(S.goals.share, {
                            pct: num(
                                Math.round(
                                    (st.goal_days / st.logged_days) * 100,
                                ),
                            ),
                        }),
                    ]),
                );
            goalKids.push(
                el("p", { class: "wr-chart-label", text: S.goals.chartLabel }),
            );
            goalKids.push(bars);
            if (st.best_month)
                goalKids.push(
                    el("p", {
                        class: "wr-sub",
                        text: fill(S.goals.best, {
                            month: fmtDate(st.best_month, { month: "long" }),
                        }),
                    }),
                );
            out.push(
                screen(
                    "goals",
                    plural(S.goals.label, st.goal_days) +
                        ": " +
                        num(st.goal_days),
                    goalKids,
                ),
            );
        }

        // 8. weight
        if (st.weight) {
            var unit = st.weight_unit === "lb" ? "lb" : "kg";
            var ch = Math.round(weightIn(st.weight.change_g, unit) * 10) / 10;
            var head =
                ch <= -0.1
                    ? S.weight.down
                    : ch >= 0.1
                      ? S.weight.up
                      : S.weight.flat;
            out.push(
                screen("weight", head, [
                    el("p", { class: "wr-eyebrow", text: S.weight.eyebrow }),
                    el("p", { class: "wr-big wr-big-md" }, [
                        el("span", { text: signed(ch, 1) }),
                        el("span", { class: "wr-unit", text: unit }),
                    ]),
                    el("p", { class: "wr-label", text: head }),
                    el("p", {
                        class: "wr-sub",
                        text: fill(S.weight.fromTo, {
                            start:
                                num(weightIn(st.weight.start_g, unit), 1) +
                                " " +
                                unit,
                            end:
                                num(weightIn(st.weight.end_g, unit), 1) +
                                " " +
                                unit,
                        }),
                    }),
                ]),
            );
        }

        // 9. share
        out.push(buildShareScreen(st));
        return out;
    }

    /* ---- share screen ---- */

    var CARD = { blob: null, file: null, url: null, promise: null };
    var shareUi = null;

    function canShareFiles() {
        if (!CARD.file || !navigator.canShare || !navigator.share) return false;
        try {
            return navigator.canShare({ files: [CARD.file] });
        } catch (e) {
            return false;
        }
    }

    function buildShareScreen(st) {
        var year = st.year;
        var preview = el("div", { class: "wr-preview" }, [
            el("div", { class: "wr-placeholder", text: S.share.preparing }),
        ]);
        var feedback = el("p", {
            class: "wr-feedback",
            role: "status",
            "aria-live": "polite",
        });
        var shareBtn = el(
            "button",
            {
                type: "button",
                class: "wr-btn wr-btn-main",
                hidden: true,
                on: { click: onShare },
            },
            [faIcon("fa-arrow-up-from-bracket"), S.share.share],
        );
        var dlBtn = el(
            "a",
            {
                class: "wr-btn wr-btn-glass",
                href: "#",
                download: "nutrition-wrapped-" + year + ".png",
                "aria-disabled": "true",
                on: { click: onDownload },
            },
            [faIcon("fa-download"), S.share.download],
        );
        var links = el("div", { class: "wr-links" }, [
            el("button", {
                type: "button",
                text: S.share.replay,
                on: {
                    click: function () {
                        goTo(0);
                    },
                },
            }),
            el("a", { href: DASH, text: S.share.dashboard }),
        ]);
        shareUi = {
            preview: preview,
            feedback: feedback,
            shareBtn: shareBtn,
            dlBtn: dlBtn,
            year: year,
        };
        var kids = [
            el("p", { class: "wr-eyebrow", text: S.share.eyebrow }),
            el("h2", { class: "wr-title", text: S.share.title }),
            preview,
            el("div", { class: "wr-actions" }, [shareBtn, dlBtn]),
            feedback,
            IOS
                ? el("p", {
                      class: "wr-sub",
                      style: "font-size:14px;text-align:center",
                      text: S.share.iosHint,
                  })
                : null,
            links,
        ];
        var s = el(
            "section",
            {
                class: "wr-screen",
                "data-tone": "share",
                "aria-label": S.share.title,
            },
            [
                el("span", { class: "wr-orb", "aria-hidden": "true" }),
                el("div", { class: "wr-inner wr-share" }, kids),
            ],
        );
        if (CARD.url) paintShare();
        else if (!CARD.promise) makeCard(st);
        return s;
    }

    /** The picture could not be drawn: say so, and offer to draw again. */
    function paintCardError() {
        if (!shareUi) return;
        clear(shareUi.preview);
        shareUi.preview.appendChild(
            el("div", { class: "wr-placeholder", role: "alert" }, [
                el("div", { class: "wr-placeholder-box" }, [
                    el("p", { text: S.share.cardError }),
                    el(
                        "button",
                        {
                            type: "button",
                            class: "wr-btn wr-btn-glass",
                            on: {
                                click: function () {
                                    if (!shareUi) return;
                                    clear(shareUi.preview);
                                    shareUi.preview.appendChild(
                                        el("div", {
                                            class: "wr-placeholder",
                                            text: S.share.preparing,
                                        }),
                                    );
                                    if (DATA) makeCard(DATA.stats);
                                },
                            },
                        },
                        [faIcon("fa-rotate-right"), S.share.cardRetry],
                    ),
                ]),
            ]),
        );
    }

    function paintShare() {
        if (!shareUi || !CARD.url) return;
        clear(shareUi.preview);
        shareUi.preview.appendChild(
            el("img", {
                src: CARD.url,
                alt: fill(S.share.imageAlt, { year: shareUi.year }),
                width: 1080,
                height: 1920,
            }),
        );
        shareUi.dlBtn.setAttribute("href", CARD.url);
        shareUi.dlBtn.removeAttribute("aria-disabled");
        if (canShareFiles()) {
            shareUi.shareBtn.hidden = false;
        }
    }

    function onShare() {
        if (!canShareFiles()) {
            shareUi.dlBtn.click();
            return;
        }
        // Called synchronously inside the click, with the File made ahead
        // of time: Safari drops the user activation across an await.
        navigator
            .share({
                files: [CARD.file],
                title: fill(S.share.shareTitle, { year: shareUi.year }),
            })
            .then(function () {
                shareUi.feedback.textContent = S.share.shared;
            })
            .catch(function (e) {
                if (e && e.name === "AbortError") return;
                shareUi.dlBtn.click();
            });
    }
    function onDownload(e) {
        if (!CARD.url) {
            e.preventDefault();
            return;
        }
        setTimeout(function () {
            shareUi.feedback.textContent = S.share.saved;
        }, 300);
    }

    /* ---- open, navigate, close ---- */

    /* While the story is open it is the only live part of the page: every
     * other top-level region (nav, main, footer, consent, …) is inert, and
     * closing gives focus back to whatever opened it. */
    var opener = null;
    var inerted = [];
    function setPageInert(on) {
        if (on) {
            Array.prototype.forEach.call(document.body.children, function (n) {
                if (n === story || n.tagName === "SCRIPT") return;
                if (n.hasAttribute("inert")) return;
                n.setAttribute("inert", "");
                inerted.push(n);
            });
        } else {
            inerted.forEach(function (n) {
                n.removeAttribute("inert");
            });
            inerted = [];
        }
    }

    function openStory(at) {
        if (story.hidden) {
            var a = document.activeElement;
            opener = a && a !== document.body ? a : null;
        }
        clear(story);
        counters = [];
        dots = [];
        screens = buildScreens(DATA);
        var year = DATA.stats.year;
        var close = el(
            "button",
            {
                type: "button",
                class: "wr-iconbtn",
                "aria-label": S.story.close,
                title: S.story.close,
                on: { click: closeStory },
            },
            faIcon("fa-xmark"),
        );
        var bar = el("div", { class: "wr-bar" }, [
            el("span", { class: "wr-brand" }, [
                logoNode(),
                S.card.title + " " + year,
            ]),
            close,
        ]);
        var dotsEl = el(
            "nav",
            { class: "wr-dots", "aria-label": S.story.ariaLabel },
            screens.map(function (s, i) {
                var b = el("button", {
                    type: "button",
                    class: "wr-dot",
                    "aria-label": fill(S.story.dotLabel, {
                        n: i + 1,
                        total: screens.length,
                    }),
                    on: {
                        click: function (e) {
                            e.stopPropagation();
                            goTo(i);
                        },
                    },
                });
                dots.push(b);
                return b;
            }),
        );
        story.setAttribute("role", "dialog");
        story.setAttribute("aria-modal", "true");
        story.setAttribute("aria-label", S.story.ariaLabel);
        add(story, [bar, dotsEl]);
        screens.forEach(function (s, i) {
            if (i < screens.length - 1)
                s.appendChild(
                    el(
                        "button",
                        {
                            type: "button",
                            class: "wr-iconbtn wr-next",
                            "aria-label": S.story.next,
                            on: {
                                click: function (e) {
                                    e.stopPropagation();
                                    goTo(i + 1);
                                },
                            },
                        },
                        faIcon("fa-chevron-down"),
                    ),
                );
            s.addEventListener("click", function (e) {
                var t = e.target;
                if (t.closest && t.closest("a,button,img")) return;
                if (i < screens.length - 1) goTo(i + 1);
            });
            story.appendChild(s);
        });
        story.hidden = false;
        setPageInert(true);
        document.documentElement.classList.add("wr-lock");
        if ("IntersectionObserver" in window) {
            if (observer) observer.disconnect();
            observer = new IntersectionObserver(
                function (entries) {
                    entries.forEach(function (en) {
                        if (en.isIntersecting && en.intersectionRatio >= 0.55)
                            setCurrent(screens.indexOf(en.target));
                    });
                },
                { root: story, threshold: [0.55] },
            );
            screens.forEach(function (s) {
                observer.observe(s);
            });
        } else {
            screens.forEach(function (s) {
                s.classList.add("is-in");
                runCounters(s);
            });
        }
        setCurrent(at || 0);
        story.scrollTop = 0;
        if (at) goTo(at, true);
        story.setAttribute("tabindex", "-1");
        story.focus({ preventScroll: true });
        document.addEventListener("keydown", onKey);
    }

    function setCurrent(i) {
        if (i < 0 || !screens[i]) return;
        current = i;
        dots.forEach(function (d, j) {
            if (j === i) d.setAttribute("aria-current", "true");
            else d.removeAttribute("aria-current");
        });
        var s = screens[i];
        if (!s.classList.contains("is-in")) {
            s.classList.add("is-in");
            runCounters(s);
        }
    }

    function goTo(i, instant) {
        if (i < 0 || i >= screens.length) return;
        screens[i].scrollIntoView({
            behavior: instant || REDUCED ? "auto" : "smooth",
            block: "start",
        });
        setCurrent(i);
    }

    function onKey(e) {
        if (story.hidden) return;
        var tag = (e.target && e.target.tagName) || "";
        if (e.key === "Escape") {
            closeStory();
            return;
        }
        if (
            e.key === "ArrowDown" ||
            e.key === "PageDown" ||
            ((e.key === " " || e.key === "Spacebar") &&
                tag !== "BUTTON" &&
                tag !== "A")
        ) {
            e.preventDefault();
            goTo(current + 1);
        } else if (e.key === "ArrowUp" || e.key === "PageUp") {
            e.preventDefault();
            goTo(current - 1);
        }
    }

    function closeStory() {
        story.hidden = true;
        clear(story);
        if (observer) observer.disconnect();
        document.documentElement.classList.remove("wr-lock");
        document.removeEventListener("keydown", onKey);
        setPageInert(false);
        shareUi = null;
        showDone();
        var back = opener;
        opener = null;
        // The opener may be gone (the done panel's replay button is rebuilt
        // above); then the done panel's heading takes focus.
        if (back && back.isConnected && typeof back.focus === "function") {
            back.focus();
            if (document.activeElement === back) return;
        }
        var h = app.querySelector("h1");
        if (h) {
            h.setAttribute("tabindex", "-1");
            h.focus();
        }
    }

    var SVGNS = "http://www.w3.org/2000/svg";
    function logoNode() {
        var s = document.createElementNS(SVGNS, "svg");
        s.setAttribute("class", "nm-logo");
        s.setAttribute("viewBox", "0 0 64 64");
        s.setAttribute("width", 22);
        s.setAttribute("height", 22);
        s.setAttribute("aria-hidden", "true");
        s.setAttribute("focusable", "false");
        var mask = document.createElementNS(SVGNS, "mask");
        mask.setAttribute("id", "nm-logo-wr");
        mask.setAttribute("maskUnits", "userSpaceOnUse");
        mask.setAttribute("x", 0);
        mask.setAttribute("y", 0);
        mask.setAttribute("width", 64);
        mask.setAttribute("height", 64);
        LOGO_SHAPES.forEach(function (sh) {
            var p = document.createElementNS(SVGNS, "path");
            p.setAttribute("d", sh.d);
            if (sh.stroke) {
                p.setAttribute("fill", "none");
                p.setAttribute("stroke", "#000");
                p.setAttribute("stroke-width", "5");
                p.setAttribute("stroke-linecap", "round");
            } else p.setAttribute("fill", sh.cut ? "#000" : "#fff");
            mask.appendChild(p);
        });
        s.appendChild(mask);
        var r = document.createElementNS(SVGNS, "rect");
        r.setAttribute("width", 64);
        r.setAttribute("height", 64);
        r.setAttribute("fill", "currentColor");
        r.setAttribute("mask", "url(#nm-logo-wr)");
        s.appendChild(r);
        return s;
    }

    /* ------------------------------------------------------------------ */
    /* the share picture                                                    */
    /* ------------------------------------------------------------------ */

    // The brand mark (logoSvg() in scripts/site-partials.ts) as paths: the
    // apple and leaf are filled, the plug face is cut out of them.
    var LOGO_SHAPES = [
        {
            d: "M32 20C26 14 10 14 9 32C8 46 18 58 25 58C28 58 30 56.5 32 56.5C34 56.5 36 58 39 58C46 58 56 46 55 32C54 14 38 14 32 20Z",
        },
        { d: "M35 15C35 8 40 4 47 4C47 11 42 15 35 15Z" },
        { d: "M22 32H42V37A10 10 0 0 1 32 47A10 10 0 0 1 22 37Z", cut: true },
        {
            d: "M27 24A2.5 2.5 0 0 1 29.5 26.5V31.5A2.5 2.5 0 0 1 24.5 31.5V26.5A2.5 2.5 0 0 1 27 24Z",
            cut: true,
        },
        {
            d: "M37 24A2.5 2.5 0 0 1 39.5 26.5V31.5A2.5 2.5 0 0 1 34.5 31.5V26.5A2.5 2.5 0 0 1 37 24Z",
            cut: true,
        },
        { d: "M32 45V51", cut: true, stroke: true },
    ];

    // 24×24 stroke icons for the tiles.
    var ICON_PATHS = {
        calendar:
            "M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM16 2v4M8 2v4M3 10h18",
        flame: "M12 2.5c.6 3.6 5.5 5.6 5.5 11a5.5 5.5 0 0 1-11 0c0-2.7 1.4-4.3 2.6-5.8.4 2 1.4 3.2 2.6 3.3-.2-3.1-.9-5.4.3-8.5Z",
        bowl: "M3 11h18a9 9 0 0 1-18 0ZM8.5 7.5c0-2 2-2 2-4M13.5 7.5c0-2 2-2 2-4",
        bolt: "M13 2 4 14h7l-1 8 9-12h-7l1-8Z",
        drop: "M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11Z",
        dumbbell: "M6.5 7v10M17.5 7v10M3.5 10v4M20.5 10v4M6.5 12h11",
        target: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18ZM12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8Z",
        star: "M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9Z",
    };

    var W = 1080;
    var H = 1920;
    var FONT =
        LANG === "ja"
            ? '"Urbanist", "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic", "Noto Sans JP", "Noto Sans CJK JP", system-ui, sans-serif'
            : '"Urbanist", "Mulish", system-ui, sans-serif';
    var MONO = '"Geist Mono", ui-monospace, monospace';
    var C = {
        bg: "#0b0d12",
        cal: "#ff9f0a",
        pro: "#8b5cf6",
        car: "#10b981",
        fat: "#f43f7e",
        wat: "#0ea5e9",
        fib: "#14b8a6",
        ink: "#ffffff",
    };

    function loadFonts(sample) {
        if (!document.fonts || !document.fonts.load) return Promise.resolve();
        var loads = [
            '800 100px "Urbanist"',
            '700 100px "Urbanist"',
            '500 100px "Urbanist"',
            '500 40px "Geist Mono"',
        ];
        if (LANG === "uk")
            loads.push('800 100px "Mulish"', '600 100px "Mulish"');
        var all = Promise.all(
            loads.map(function (f) {
                return document.fonts.load(f, sample).catch(function () {});
            }),
        );
        // Never hold the picture hostage to a slow font CDN.
        return Promise.race([
            all,
            new Promise(function (r) {
                setTimeout(r, 4000);
            }),
        ]);
    }

    function font(weight, size, mono) {
        return weight + " " + size + "px " + (mono ? MONO : FONT);
    }

    /** Shrink the font until text fits maxW; returns the size used (and
     * leaves ctx.font set to it). */
    function fitFont(ctx, text, weight, size, maxW, min, mono) {
        var floor = min || 20;
        var s = size;
        ctx.font = font(weight, s, mono);
        while (s > floor && ctx.measureText(text).width > maxW) {
            s = Math.max(floor, s - 2);
            ctx.font = font(weight, s, mono);
        }
        return s;
    }
    /** Draw one line of text at (x, y), no wider than maxW: shrunk down to
     * `min`, then cut with an ellipsis if it still does not fit. */
    function fitText(ctx, text, weight, size, min, maxW, x, y, mono) {
        fitFont(ctx, text, weight, size, maxW, min, mono);
        ctx.fillText(ellipsize(ctx, text, maxW), x, y);
    }
    function ellipsize(ctx, text, maxW) {
        if (ctx.measureText(text).width <= maxW) return text;
        var t = text;
        while (t.length > 1 && ctx.measureText(t + "…").width > maxW)
            t = t.slice(0, -1);
        return t.replace(/\s+$/, "") + "…";
    }
    function rrect(ctx, x, y, w, h, r) {
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
        else {
            ctx.moveTo(x + r, y);
            ctx.arcTo(x + w, y, x + w, y + h, r);
            ctx.arcTo(x + w, y + h, x, y + h, r);
            ctx.arcTo(x, y + h, x, y, r);
            ctx.arcTo(x, y, x + w, y, r);
            ctx.closePath();
        }
    }
    function blob(ctx, x, y, r, color, alpha) {
        var g = ctx.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, hexA(color, alpha));
        g.addColorStop(1, hexA(color, 0));
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, W, H);
    }
    function hexA(hex, a) {
        var n = parseInt(hex.slice(1), 16);
        return (
            "rgba(" +
            ((n >> 16) & 255) +
            "," +
            ((n >> 8) & 255) +
            "," +
            (n & 255) +
            "," +
            a +
            ")"
        );
    }
    function drawIcon(ctx, name, x, y, size, color) {
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(size / 24, size / 24);
        ctx.strokeStyle = color;
        ctx.lineWidth = 2.2;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.stroke(new Path2D(ICON_PATHS[name]));
        ctx.restore();
    }
    function drawLogo(ctx, x, y, size) {
        var off = document.createElement("canvas");
        off.width = off.height = size;
        var o = off.getContext("2d");
        o.scale(size / 64, size / 64);
        o.fillStyle = "#fff";
        LOGO_SHAPES.forEach(function (sh) {
            var p = new Path2D(sh.d);
            if (!sh.cut) o.fill(p);
        });
        o.globalCompositeOperation = "destination-out";
        LOGO_SHAPES.forEach(function (sh) {
            var p = new Path2D(sh.d);
            if (!sh.cut) return;
            if (sh.stroke) {
                o.lineWidth = 5;
                o.lineCap = "round";
                o.stroke(p);
            } else o.fill(p);
        });
        ctx.drawImage(off, x, y);
    }

    function cardStats(st) {
        var tt = st.totals;
        var list = [
            {
                v: num(st.logged_days),
                l: plural(S.card.days, st.logged_days),
                c: C.car,
                i: "calendar",
            },
            {
                v: num(st.longest_streak),
                l: plural(S.card.streak, st.longest_streak),
                c: C.cal,
                i: "flame",
            },
            {
                v: compact(st.meals),
                l: plural(S.card.meals, st.meals),
                c: C.fat,
                i: "bowl",
            },
            {
                v: compact(tt.calories),
                l: S.card.calories,
                c: C.cal,
                i: "bolt",
            },
            {
                v: num(tt.protein_g / 1000, tt.protein_g >= 100000 ? 0 : 1),
                l: S.card.protein,
                c: C.pro,
                i: "dumbbell",
            },
        ];
        if (st.goal_days != null && st.goal_days > 0)
            list.push({
                v: num(st.goal_days),
                l: plural(S.card.goalDays, st.goal_days),
                c: C.car,
                i: "target",
            });
        else
            list.push({
                v: num(tt.water_ml / 1000, tt.water_ml >= 100000 ? 0 : 1),
                l: S.card.water,
                c: C.wat,
                i: "drop",
            });
        return list;
    }

    function drawCard(st) {
        var cv = document.createElement("canvas");
        cv.width = W;
        cv.height = H;
        var ctx = cv.getContext("2d");
        var P = 84;

        // Background: deep base, four nutrient-colour glows, a soft sheen.
        ctx.fillStyle = "#140c2a";
        ctx.fillRect(0, 0, W, H);
        blob(ctx, 120, 160, 900, C.cal, 0.95);
        blob(ctx, 1040, 760, 760, C.fat, 0.85);
        blob(ctx, 60, 1350, 900, C.pro, 0.9);
        blob(ctx, 1000, 1900, 760, C.wat, 0.8);
        var sheen = ctx.createLinearGradient(0, 0, 0, H);
        sheen.addColorStop(0, "rgba(11,13,18,0)");
        sheen.addColorStop(0.55, "rgba(11,13,18,0.12)");
        sheen.addColorStop(1, "rgba(11,13,18,0.45)");
        ctx.fillStyle = sheen;
        ctx.fillRect(0, 0, W, H);
        // Big decorative rings.
        ctx.strokeStyle = "rgba(255,255,255,0.10)";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(W - 40, 420, 260, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(W - 40, 420, 360, 0, Math.PI * 2);
        ctx.stroke();

        ctx.textBaseline = "alphabetic";
        ctx.fillStyle = C.ink;

        // Header: logo + name.
        drawLogo(ctx, P, 104, 60);
        ctx.font = font(800, 40);
        ctx.fillText("Nutrition MCP", P + 76, 148);

        // Title + year.
        fitText(ctx, S.card.title, 800, 84, 48, W - 2 * P, P, 330);
        ctx.font = font(800, 300, false);
        var yr = String(st.year);
        ctx.save();
        var yg = ctx.createLinearGradient(P, 360, P + 700, 600);
        yg.addColorStop(0, "#ffffff");
        yg.addColorStop(1, "#ffe7c2");
        ctx.fillStyle = yg;
        ctx.shadowColor = "rgba(11,13,18,0.25)";
        ctx.shadowBlur = 40;
        ctx.fillText(yr, P - 10, 600);
        ctx.restore();
        if (st.partial) {
            var yw = ctx.measureText(yr).width;
            fitFont(ctx, S.card.soFar, 700, 40, W - 2 * P - 52, 26);
            var label = ellipsize(ctx, S.card.soFar, W - 2 * P - 52);
            var lw = ctx.measureText(label).width + 52;
            var lx = Math.min(P + yw + 20, W - P - lw);
            rrect(ctx, lx, 500, lw, 72, 36);
            ctx.fillStyle = "rgba(11,13,18,0.35)";
            ctx.fill();
            ctx.fillStyle = C.ink;
            ctx.fillText(label, lx + 26, 549);
        }

        // Six tiles, 2 × 3.
        var gap = 32;
        var tw = (W - 2 * P - gap) / 2;
        var th = 250;
        var top = 680;
        cardStats(st).forEach(function (s, i) {
            var x = P + (i % 2) * (tw + gap);
            var y = top + Math.floor(i / 2) * (th + gap);
            rrect(ctx, x, y, tw, th, 40);
            ctx.fillStyle = "rgba(11,13,18,0.30)";
            ctx.fill();
            ctx.strokeStyle = "rgba(255,255,255,0.16)";
            ctx.lineWidth = 2;
            ctx.stroke();
            // Icon chip.
            ctx.beginPath();
            ctx.arc(x + 66, y + 66, 34, 0, Math.PI * 2);
            ctx.fillStyle = s.c;
            ctx.fill();
            drawIcon(ctx, s.i, x + 66 - 19, y + 66 - 19, 38, "#ffffff");
            // Value + label.
            ctx.fillStyle = C.ink;
            fitText(ctx, s.v, 800, 104, 40, tw - 64, x + 32, y + 192);
            ctx.globalAlpha = 0.85;
            fitText(ctx, s.l, 600, 34, 22, tw - 64, x + 32, y + 230);
            ctx.globalAlpha = 1;
        });

        // Most logged food.
        var foodY = top + 3 * (th + gap) + 4;
        if (st.top_foods && st.top_foods.length) {
            var fh = 176;
            rrect(ctx, P, foodY, W - 2 * P, fh, 40);
            var fg = ctx.createLinearGradient(P, 0, W - P, 0);
            fg.addColorStop(0, "rgba(255,255,255,0.22)");
            fg.addColorStop(1, "rgba(255,255,255,0.08)");
            ctx.fillStyle = fg;
            ctx.fill();
            ctx.beginPath();
            ctx.arc(W - P - 88, foodY + fh / 2, 46, 0, Math.PI * 2);
            ctx.fillStyle = C.cal;
            ctx.fill();
            drawIcon(
                ctx,
                "star",
                W - P - 88 - 26,
                foodY + fh / 2 - 26,
                52,
                "#fff",
            );
            ctx.fillStyle = C.ink;
            ctx.globalAlpha = 0.85;
            var maxW = W - 2 * P - 40 - 170;
            fitText(
                ctx,
                upper(S.card.topFood),
                500,
                28,
                20,
                maxW,
                P + 40,
                foodY + 64,
                true,
            );
            ctx.globalAlpha = 1;
            fitText(
                ctx,
                st.top_foods[0].name,
                800,
                60,
                40,
                maxW,
                P + 40,
                foodY + 134,
            );
        }

        // The address, from wherever this page was served.
        var addr = location.host + "/wrapped";
        ctx.textAlign = "center";
        ctx.font = font(500, 32, true);
        ctx.fillStyle = "rgba(255,255,255,0.9)";
        ctx.fillText(addr, W / 2, H - 72);
        ctx.textAlign = "start";
        return cv;
    }

    function makeCard(st) {
        if (CARD.promise) return CARD.promise;
        var sample =
            S.card.title +
            " " +
            allForms(S.card.days) +
            allForms(S.card.meals) +
            allForms(S.card.streak) +
            allForms(S.card.goalDays) +
            S.card.soFar +
            upper(S.card.topFood) +
            " 0123456789" +
            ((st.top_foods && st.top_foods[0] && st.top_foods[0].name) || "");
        CARD.promise = loadFonts(sample)
            .then(function () {
                // Preview only: ?cardfail=1 fails the first drawing.
                if (LOCAL && params.get("cardfail") === "1" && !CARD.failed) {
                    CARD.failed = true;
                    throw new Error("preview");
                }
                var cv = drawCard(st);
                return new Promise(function (resolve) {
                    if (!cv.toBlob) return resolve(dataUrlBlob(cv));
                    try {
                        cv.toBlob(function (b) {
                            resolve(b || dataUrlBlob(cv));
                        }, "image/png");
                    } catch (e) {
                        resolve(dataUrlBlob(cv));
                    }
                });
            })
            .then(function (blob) {
                if (!blob) throw new Error("no picture");
                if (CARD.url) URL.revokeObjectURL(CARD.url);
                CARD.blob = blob;
                CARD.url = URL.createObjectURL(blob);
                try {
                    CARD.file = new File(
                        [blob],
                        "nutrition-wrapped-" + st.year + ".png",
                        { type: "image/png" },
                    );
                } catch (e) {
                    CARD.file = null;
                }
                paintShare();
                if (LOCAL && params.get("card") === "1") showCardOnly();
            })
            .catch(function () {
                // Let the next attempt (the retry button, or the next time
                // the story opens) draw it again.
                CARD.promise = null;
                paintCardError();
            });
        return CARD.promise;
    }

    /** toBlob's fallback: the canvas as a data: URL, decoded to a Blob
     * here (fetch() of a data: URL would need connect-src data:). */
    function dataUrlBlob(cv) {
        try {
            var url = cv.toDataURL("image/png");
            var comma = url.indexOf(",");
            if (comma < 0 || url.indexOf(";base64") < 0) return null;
            var bin = atob(url.slice(comma + 1));
            var bytes = new Uint8Array(bin.length);
            for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            return new Blob([bytes], { type: "image/png" });
        } catch (e) {
            return null;
        }
    }

    // Preview only (scripts/wrapped-preview.ts): the picture full-screen,
    // so a headless browser can screenshot it.
    function showCardOnly() {
        document.body.appendChild(
            el("div", { class: "wr-cardview" }, [
                el("img", { src: CARD.url, alt: "" }),
            ]),
        );
    }

    /* ------------------------------------------------------------------ */
    /* load                                                                 */
    /* ------------------------------------------------------------------ */

    /** Take ?year= out of the address bar, keeping every other parameter
     * and the hash. */
    function dropYearParam() {
        if (!params.has("year")) return;
        params.delete("year");
        try {
            var q = params.toString();
            history.replaceState(
                history.state,
                "",
                location.pathname + (q ? "?" + q : "") + location.hash,
            );
        } catch (e) {}
    }

    /** The ?year= to ask for, or null for the default year. The server
     * allows the current and previous year in the user's own timezone,
     * which can be a year off the browser clock, so only years outside
     * every such pair are dropped here; a 400 from the server (see load)
     * is what decides. A ?year= that is never sent (not four digits, or
     * outside that window) leaves the address bar too. */
    var askYear = (function () {
        var y = params.get("year");
        if (!y || !/^\d{4}$/.test(y)) {
            dropYearParam();
            return null;
        }
        var now = new Date().getFullYear();
        var n = +y;
        if (n < now - 2 || n > now + 1) {
            dropYearParam();
            return null;
        }
        return y;
    })();

    /** Ask for the stats. `retry`: the error panel's Try again, which has
     * already put a loading panel in #wr-app (the teaser is hidden). */
    function load(retry) {
        var qs = "";
        var sentYear = askYear;
        if (sentYear) qs = "?year=" + sentYear;
        if (LOCAL && params.get("state")) {
            qs +=
                (qs ? "&" : "?") +
                "state=" +
                encodeURIComponent(params.get("state"));
        }
        if (!retry) showLoading();
        fetch("/api/dashboard/wrapped" + qs, {
            credentials: "same-origin",
            cache: "no-store",
            headers: { Accept: "application/json" },
        })
            .then(function (res) {
                if (res.status === 401) {
                    // Signed out (perhaps since the first try): back to the
                    // teaser, never a blank page.
                    hideLoading();
                    clear(app);
                    teaser.hidden = false;
                    return null;
                }
                return res
                    .json()
                    .catch(function () {
                        return null;
                    })
                    .then(function (body) {
                        hideLoading();
                        if (
                            res.status === 400 &&
                            sentYear &&
                            body &&
                            body.error === "bad_request"
                        ) {
                            // That year is not on offer: forget it for good
                            // (Try again never resends it) and ask once for
                            // the default year.
                            askYear = null;
                            dropYearParam();
                            load(retry);
                            return null;
                        }
                        if (!res.ok || !body || !body.ok || !body.stats) {
                            showError(res.status);
                            return null;
                        }
                        return body;
                    });
            })
            .then(function (body) {
                if (!body) return;
                var st = body.stats;
                if (!st.enough) {
                    showNotEnough(st);
                    return;
                }
                DATA = body;
                teaser.hidden = true;
                clear(app);
                makeCard(st);
                // Preview only: ?screen=N opens the story at screen N.
                openStory(LOCAL ? +params.get("screen") || 0 : 0);
            })
            .catch(function () {
                hideLoading();
                showError(0);
            });
    }

    load();
})();
