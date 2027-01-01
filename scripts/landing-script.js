(function () {
    var reduceMotion = window.matchMedia(
        "(prefers-reduced-motion: reduce)",
    ).matches;

    // The page's own language, stamped on <html lang> by the generator. One
    // script serves all ten locales, so it never names a locale of its own:
    // every number and every plural is formatted in the one it was rendered
    // in, and every word it shows was rendered into the markup.
    var NUM_LOCALE = document.documentElement.lang || "en";

    function fmtInt(n) {
        return Math.round(n).toLocaleString(NUM_LOCALE);
    }
    function fmtDec(n, digits) {
        return n.toLocaleString(NUM_LOCALE, {
            minimumFractionDigits: digits,
            maximumFractionDigits: digits,
        });
    }
    function pad2(n) {
        return (n < 10 ? "0" : "") + n;
    }

    // ---------- demo video ----------
    // The poster is a link to YouTube. A plain click swaps it for the player
    // in place; until then nothing is requested from YouTube. The player
    // refuses to run without a referrer, and the site sends none, so the
    // frame sets its own policy (the origin only).
    var play = document.querySelector(".lp-video-play");
    if (play)
        play.addEventListener("click", function (e) {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            e.preventDefault();
            var frame = document.createElement("iframe");
            frame.title = play.getAttribute("data-title");
            frame.allow = "autoplay; encrypted-media; picture-in-picture";
            frame.allowFullscreen = true;
            frame.referrerPolicy = "strict-origin-when-cross-origin";
            // The address is spelled out here and only the id read from the
            // page, so the markup can never point the frame elsewhere.
            frame.src =
                "https://www.youtube-nocookie.com/embed/" +
                encodeURIComponent(play.getAttribute("data-video")) +
                "?autoplay=1&rel=0&playsinline=1&hl=" +
                encodeURIComponent(NUM_LOCALE);
            play.replaceWith(frame);
            frame.focus();
        });

    // ---------- odometer ----------
    // One reel of 0-9 per digit of the real figure: the digits that roll are
    // the digits that are true. Rightmost reels start first. Widths are the
    // design's per-digit advance in em, so a "1" doesn't sit in a "0"-wide
    // slot.
    var DIGIT_W = [0.61, 0.36, 0.58, 0.52, 0.59, 0.58, 0.57, 0.55, 0.58, 0.57];
    function setOdometer(el, digits, spoken) {
        var text = spoken;
        // The tile's translated label sits beside the figure in .odo-cap;
        // the spoken name is the figure plus that label, never English.
        var tile = el.closest(".lp-tile");
        var cap = tile && tile.querySelector(".odo-cap");
        var capText = cap ? cap.textContent.trim() : "";
        el.setAttribute(
            "aria-label",
            capText ? text + " " + capText : text + " calories tracked",
        );
        if (reduceMotion) {
            el.textContent = digits;
            el._shape = null;
            return;
        }
        var shape = digits.replace(/[0-9]/g, "0");
        if (el._shape !== shape) {
            el._shape = shape;
            el.textContent = "";
            el._reels = [];
            digits.split("").forEach(function (ch) {
                var cell = document.createElement("span");
                if (ch < "0" || ch > "9") {
                    cell.className = "lp-odo-sep";
                    cell.textContent = ch;
                    el.appendChild(cell);
                    return;
                }
                cell.className = "lp-odo-d";
                var col = document.createElement("span");
                col.className = "lp-odo-col";
                for (var d = 0; d < 10; d++) {
                    var face = document.createElement("span");
                    face.textContent = d;
                    col.appendChild(face);
                }
                cell.appendChild(col);
                el.appendChild(cell);
                el._reels.push({ cell: cell, col: col });
            });
        }
        var nums = digits.replace(/[^0-9]/g, "");
        var reels = el._reels;
        // Paint at rest first, so a fresh reel rolls up from 0 instead of
        // appearing already in place.
        requestAnimationFrame(function () {
            requestAnimationFrame(function () {
                reels.forEach(function (r, j) {
                    var d = Number(nums.charAt(j));
                    var delay = (reels.length - 1 - j) * 70 + "ms";
                    r.cell.style.width = DIGIT_W[d] + "em";
                    r.cell.style.transitionDelay = delay;
                    r.col.style.transitionDelay = delay;
                    r.col.style.transform = "translateY(-" + d * 10 + "%)";
                });
            });
        });
    }

    // ---------- units ----------
    // Every mass the API returns is in grams and every volume in ml, and
    // only ever rendered through these, so the Metric / Imperial toggle is a
    // repaint and never a refetch.
    var UNIT_STORE = "stats-unit";
    function initialUnit() {
        try {
            var savedUnit = localStorage.getItem(UNIT_STORE);
            if (savedUnit === "kg" || savedUnit === "lb") return savedUnit;
            if (/^en-US\b/i.test(navigator.language || "")) return "lb";
        } catch (e) {}
        return "kg";
    }
    var unit = initialUnit();
    var LB_G = 453.59237;
    var OZ_G = 28.349523125;
    var GAL_ML = 3785.41;
    var FLOZ_ML = 29.5735;
    var MASS = {
        total_protein_g: 1,
        total_carbs_g: 1,
        total_fat_g: 1,
        weight_lost_g: 1,
    };
    function display(key, v) {
        if (key in MASS) {
            var big = unit === "kg" ? v / 1000 : v / LB_G;
            var digits =
                key === "weight_lost_g" && unit === "kg"
                    ? fmtDec(big, 1)
                    : fmtInt(big);
            return { digits: digits, unit: unit };
        }
        if (key === "total_water_ml") {
            return {
                digits: fmtInt(unit === "kg" ? v / 1000 : v / GAL_ML),
                unit: unit === "kg" ? "L" : "gal",
            };
        }
        if (key === "total_calories")
            return { digits: fmtInt(v), unit: "kcal" };
        return { digits: fmtInt(v), unit: "" };
    }

    // ---------- live deltas ----------
    // Net change since this page was opened, in a unit small enough to see
    // it move: grams under kg, ounces under lb, ml under L, fl oz under gal.
    // `small` and `big` are how many g (or ml) one of each unit holds.
    var MASS_DELTA = {
        kg: { small: 1, smallUnit: " g", big: 1000, bigUnit: " kg" },
        lb: { small: OZ_G, smallUnit: " oz", big: LB_G, bigUnit: " lb" },
    };
    var WATER_DELTA = {
        kg: { small: 1, smallUnit: " ml", big: 1000, bigUnit: " L" },
        lb: {
            small: FLOZ_ML,
            smallUnit: " fl oz",
            big: GAL_ML,
            bigUnit: " gal",
        },
    };
    var plural = new Intl.PluralRules(NUM_LOCALE);
    function foodLogsDelta(tile, diff) {
        var n = Math.round(diff);
        if (!n) return "";
        var cat = plural.select(Math.abs(n));
        var word =
            tile.getAttribute("data-plural-" + cat) ||
            tile.getAttribute("data-plural-other") ||
            "";
        return fmtInt(Math.abs(n)) + (word ? " " + word : "");
    }
    function deltaText(key, tile, diff) {
        var n;
        if (key === "total_calories") {
            n = Math.round(diff);
            if (!n) return "";
            return fmtInt(Math.abs(n)) + " kcal";
        }
        if (key === "food_logs") return foodLogsDelta(tile, diff);
        var a = Math.abs(diff);
        var scales = key in MASS ? MASS_DELTA : WATER_DELTA;
        var scale = unit === "kg" ? scales.kg : scales.lb;
        if (!(a < scale.big)) return fmtDec(a / scale.big, 1) + scale.bigUnit;
        n = Math.round(a / scale.small);
        return n ? fmtInt(n) + scale.smallUnit : "";
    }
    function showDelta(key, tile, diff, quiet) {
        var chip = tile.querySelector(".lp-delta");
        if (!chip) return;
        var t = deltaText(key, tile, diff);
        if (!t) {
            chip.hidden = true;
            return;
        }
        chip.hidden = false;
        chip.classList.toggle("down", diff < 0);
        chip.textContent = (diff > 0 ? "+" : "−") + t;
        if (quiet) return;
        // Restart the chip's rise so a second change is noticed.
        chip.style.animation = "none";
        void chip.offsetWidth;
        chip.style.animation = "";
    }

    // ---------- tiles ----------
    var KEYS = [
        "total_calories",
        "food_logs",
        "total_protein_g",
        "total_carbs_g",
        "total_fat_g",
        "weight_lost_g",
        "total_water_ml",
    ];
    function paintTile(key, v, base, live, quiet) {
        var tile = document.querySelector('.lp-tile[data-tile="' + key + '"]');
        if (!tile) return;
        if (typeof v !== "number") {
            // weight_lost_g / total_water_ml are optional in /api/stats: a
            // tile with nothing to show is hidden rather than reading NaN.
            tile.hidden = true;
            return;
        }
        tile.hidden = false;
        var shown = display(key, v);
        var odo = tile.querySelector("[data-odo]");
        var unitEl = tile.querySelector(".lp-unit");
        if (unitEl) unitEl.textContent = shown.unit;
        if (odo)
            setOdometer(
                odo,
                shown.digits,
                shown.digits + (shown.unit ? " " + shown.unit : ""),
            );
        if (base && typeof base[key] === "number")
            showDelta(key, tile, v - base[key], quiet);
        if (live) {
            tile.classList.add("is-live");
            clearTimeout(tile._live);
            tile._live = setTimeout(function () {
                tile.classList.remove("is-live");
            }, 2200);
        }
    }

    // `prev` is the last stats object painted, or null on first load.
    // Unchanged figures are left alone so the page is still while nothing
    // happens.
    function setStats(stats, prev, base) {
        KEYS.forEach(function (key) {
            var v = stats[key];
            var before = prev ? prev[key] : null;
            if (prev && before === v) return;
            paintTile(key, v, base, !!prev, false);
        });
        document
            .querySelectorAll('[data-stat="timezones"]')
            .forEach(function (b) {
                if (typeof stats.timezones === "number")
                    b.textContent = fmtInt(stats.timezones);
            });
        // The "Live stats" nav badge is site.js's (it is on every page);
        // handing it the figures fetched here keeps this page on one poll,
        // and passing our page-load baseline keeps the badge in step with
        // the food-log tile's delta chip.
        document.dispatchEvent(
            new CustomEvent("live-stats", {
                detail: { stats: stats, base: base },
            }),
        );
    }

    // ---------- world map ----------
    var SVGNS = "http://www.w3.org/2000/svg";
    // gen-map-data.ts parks every UTC-equivalent zone on null island, which
    // would draw a dot in the Atlantic. Skip them.
    var UTC_TZS = {
        UTC: 1,
        "Etc/UTC": 1,
        "Etc/GMT": 1,
        GMT: 1,
        "Etc/Greenwich": 1,
    };
    // [halo, core] radius per level 1-5. A circle is read by its area, so
    // radii step by roughly root-2 in area terms rather than linearly.
    var TZ_RADII = [
        [5.5, 2.0],
        [7.2, 2.55],
        [9.2, 3.15],
        [11.2, 3.75],
        [14.5, 4.7],
    ];
    // The design crops the poles: every y moves up by 20 into a 1000 x 440
    // box.
    var MAP_DY = 20;
    // The halos breathe in this many staggered phases. Each phase is its own
    // <svg> stacked over the map, so the pulse is one opacity animation per
    // layer (the compositor's job) instead of a repaint of every dot on the
    // map each frame.
    var HALO_PHASES = 3;
    var HALO_GROW = 1.2;
    function mapLayer(svg, cls) {
        var layer = document.createElementNS(SVGNS, "svg");
        layer.setAttribute("viewBox", svg.getAttribute("viewBox"));
        layer.setAttribute(
            "preserveAspectRatio",
            svg.getAttribute("preserveAspectRatio"),
        );
        layer.setAttribute("aria-hidden", "true");
        layer.setAttribute("class", "lp-tz-layer " + cls);
        return layer;
    }
    function buildMap(mapData, tzLevels) {
        var svg = document.getElementById("world-svg");
        if (!svg || !mapData) return;
        // Every land dot is one sub-path of a single <path>: one node for
        // the browser to keep instead of a thousand-odd circles.
        var d = "";
        mapData.land.forEach(function (p) {
            d +=
                "M" +
                +(p[0] - 1.9).toFixed(2) +
                " " +
                +(p[1] - MAP_DY).toFixed(2) +
                "a1.9 1.9 0 1 0 3.8 0a1.9 1.9 0 1 0-3.8 0";
        });
        var land = document.createElementNS(SVGNS, "path");
        land.setAttribute("d", d);
        land.setAttribute("class", "lp-land");
        svg.appendChild(land);
        var wrap = svg.parentNode;
        var halos = [];
        for (var h = 0; h < HALO_PHASES; h++) {
            var layer = mapLayer(svg, "lp-tz-halos");
            // Negative, so every phase is mid-breath from its first frame.
            layer.style.animationDelay = (-3 * h) / HALO_PHASES + "s";
            halos.push(layer);
            wrap.appendChild(layer);
        }
        var cores = mapLayer(svg, "lp-tz-cores");
        wrap.appendChild(cores);
        var seen = {};
        var plotted = 0;
        function sizeDot(dot, level) {
            var r = TZ_RADII[level - 1];
            dot.halo.setAttribute("r", r[0] * HALO_GROW);
            dot.core.setAttribute("r", r[1]);
            dot.level = level;
        }
        Object.keys(tzLevels || {}).forEach(function (tz) {
            if (UTC_TZS[tz]) return;
            var pt = mapData.tz[tz];
            if (!pt) return;
            var level = Math.min(
                TZ_RADII.length,
                Math.max(1, Math.round(tzLevels[tz]) || 1),
            );
            // Alias spellings (Europe/Kiev vs Europe/Kyiv) project to the
            // same point and share one dot, at the larger level.
            var k = pt[0] + "," + pt[1];
            if (seen[k]) {
                if (level > seen[k].level) sizeDot(seen[k], level);
                return;
            }
            var halo = document.createElementNS(SVGNS, "circle");
            var core = document.createElementNS(SVGNS, "circle");
            [halo, core].forEach(function (c) {
                c.setAttribute("cx", pt[0]);
                c.setAttribute("cy", pt[1] - MAP_DY);
            });
            halo.setAttribute("class", "lp-tz-halo");
            core.setAttribute("class", "lp-tz-core");
            var dot = { halo: halo, core: core, level: 0 };
            sizeDot(dot, level);
            halos[plotted % HALO_PHASES].appendChild(halo);
            cores.appendChild(core);
            seen[k] = dot;
            plotted++;
        });
    }

    // ---------- load data, then keep it live ----------
    var POLL_MS = 5000;
    // While the stats section is off screen nothing on it is being read, so
    // the poll drops to the cadence site.js keeps for the nav badge on every
    // other page (the badge is fed from here on this one).
    var IDLE_POLL_MS = 60000;
    var lastStats = null;
    var baseStats = null;
    var pollTimer = null;
    var nextAt = 0;
    var openedAt = Date.now();
    var liveEl = document.getElementById("facts-live");
    // The translated word the generator rendered into that node, captured
    // before the first update rewrites it, so the line is rebuilt from it
    // rather than replaced with English.
    var liveLabel = liveEl ? liveEl.textContent.trim() : "";
    var countEl = document.getElementById("stats-next");
    var sinceEl = document.getElementById("stats-since");
    var ringEl = document.getElementById("stats-ring");
    var statsSec = document.getElementById("stats");
    var mapBlock = document.getElementById("map-block");
    // Without IntersectionObserver everything counts as on screen, which is
    // how the page behaved before any of this was gated.
    var canWatch = "IntersectionObserver" in window;
    var statsOn = !canWatch;

    // The ring's two halves are CSS animations on transform, and only run
    // under #stats.is-on. A new cycle rewinds them in place (`ms` into the
    // cycle) rather than rebuilding the element.
    function restartRing(ms) {
        if (!ringEl || reduceMotion || !statsOn) return;
        if (!ringEl.getAnimations) return;
        ringEl.getAnimations({ subtree: true }).forEach(function (a) {
            a.currentTime = ms || 0;
            a.play();
        });
    }
    function elapsed(ms) {
        var s = Math.floor(ms / 1000);
        var h = Math.floor(s / 3600);
        var m = Math.floor((s % 3600) / 60);
        s = s % 60;
        return h ? h + "h " + m + "m" : m ? m + "m " + s + "s" : s + "s";
    }
    function tick() {
        if (countEl && nextAt)
            countEl.textContent = fmtInt(
                Math.max(1, Math.ceil((nextAt - Date.now()) / 1000)),
            );
        if (sinceEl) sinceEl.textContent = elapsed(Date.now() - openedAt);
    }
    // The 1s countdown only runs while someone can see it.
    var tickTimer = null;
    function syncTicker() {
        var want = statsOn && !document.hidden;
        if (want && !tickTimer) {
            tick();
            tickTimer = setInterval(tick, 1000);
        } else if (!want && tickTimer) {
            clearInterval(tickTimer);
            tickTimer = null;
        }
    }
    syncTicker();

    // ---------- Metric / Imperial toggle ----------
    var unitBtns = [].slice.call(document.querySelectorAll("[data-unit]"));
    function paintUnitToggle() {
        unitBtns.forEach(function (b) {
            b.setAttribute(
                "aria-pressed",
                b.getAttribute("data-unit") === unit ? "true" : "false",
            );
        });
    }
    paintUnitToggle();
    unitBtns.forEach(function (b) {
        b.addEventListener("click", function () {
            var next = b.getAttribute("data-unit");
            if (next === unit) return;
            unit = next;
            try {
                localStorage.setItem(UNIT_STORE, unit);
            } catch (e) {}
            paintUnitToggle();
            if (!lastStats) return;
            // Repainted in place: the figures did not change, only the unit
            // they are written in, so nothing glows.
            KEYS.forEach(function (key) {
                if (key in MASS || key === "total_water_ml")
                    paintTile(key, lastStats[key], baseStats, false, true);
            });
        });
    });

    function fetchStats() {
        return fetch("/api/stats", { cache: "no-store" }).then(function (r) {
            if (!r.ok) throw new Error("stats");
            return r.json();
        });
    }
    function poll() {
        pollTimer = null;
        if (document.hidden) return;
        fetchStats()
            .then(function (stats) {
                setStats(stats, lastStats, baseStats);
                lastStats = stats;
                if (liveEl) liveEl.classList.remove("stale");
            })
            .catch(function () {
                if (liveEl) liveEl.classList.add("stale");
            })
            .then(schedule);
    }
    function schedule() {
        if (pollTimer || document.hidden) return;
        var ms = statsOn ? POLL_MS : IDLE_POLL_MS;
        nextAt = Date.now() + ms;
        restartRing(0);
        pollTimer = setTimeout(poll, ms);
        if (tickTimer) tick();
    }
    // A background tab stops polling; coming back refetches at once.
    document.addEventListener("visibilitychange", function () {
        syncTicker();
        if (document.hidden) {
            clearTimeout(pollTimer);
            pollTimer = null;
        } else if (lastStats) {
            poll();
        }
    });
    // The map's halos and the refresh ring animate only under .is-on, which
    // is set while their block is on screen; the stats section also sets
    // the poll's pace.
    function setStatsOn(on) {
        if (on === statsOn) return;
        statsOn = on;
        statsSec.classList.toggle("is-on", on);
        var left = nextAt - Date.now();
        if (on && pollTimer && left > POLL_MS) {
            // Scrolled back in on the idle pace: refresh now.
            clearTimeout(pollTimer);
            nextAt = Date.now();
            poll();
        } else if (on && pollTimer) {
            restartRing(POLL_MS - left);
        }
        syncTicker();
    }
    function watchStats() {
        if (!canWatch) {
            if (statsSec) statsSec.classList.add("is-on");
            if (mapBlock) mapBlock.classList.add("is-on");
            return;
        }
        var onScreen = new IntersectionObserver(function (entries) {
            entries.forEach(function (e) {
                if (e.target === statsSec) setStatsOn(e.isIntersecting);
                else e.target.classList.toggle("is-on", e.isIntersecting);
            });
        });
        if (statsSec) onScreen.observe(statsSec);
        if (mapBlock) onScreen.observe(mapBlock);
    }
    watchStats();
    Promise.all([
        fetchStats(),
        fetch("/map-data.json").then(function (r) {
            return r.ok ? r.json() : null;
        }),
    ])
        .then(function (res) {
            var stats = res[0];
            setStats(stats, null, null);
            lastStats = stats;
            baseStats = stats;
            buildMap(res[1], stats.timezone_levels);
            if (liveEl) {
                liveEl.classList.add("on");
                // The deltas are measured from this moment.
                var t = new Date().toLocaleTimeString(NUM_LOCALE, {
                    hour: "numeric",
                    minute: "2-digit",
                });
                liveEl.textContent = (liveLabel ? liveLabel + " · " : "") + t;
            }
            schedule();
        })
        .catch(function () {
            var row = document.getElementById("stat-row");
            var map = document.getElementById("map-block");
            var meta = document.getElementById("stats-meta");
            if (row) row.hidden = true;
            if (map) map.hidden = true;
            if (meta) meta.hidden = true;
        });

    // ---------- hero chat replay ----------
    // Every message is in the markup, so a reader without script (or with
    // reduced motion) gets the whole conversation. With motion, the first
    // exchange (up to and including the first reply) stays exactly as the
    // server rendered it — it is the first thing anyone sees — and the turns
    // after it are lifted out and replayed once the thread is on screen: each
    // turn rising in, a typing indicator, then the reply and its card. Every
    // entrance is opacity and transform only (nm-msg on .lp-new).
    var thread = document.getElementById("hero-thread");
    var pauseBtn = document.querySelector("[data-hero-pause]");
    var replayBtn = document.querySelector("[data-hero-replay]");
    var heroItems = thread ? [].slice.call(thread.children) : [];
    var heroKeep = heroItems.length;
    for (var hk = 0; hk < heroItems.length; hk++) {
        if (heroItems[hk].getAttribute("data-kind") === "ai") {
            heroKeep = hk + 1;
            break;
        }
    }
    var script = heroItems.slice(heroKeep);
    function initHeroReplay() {
        script.forEach(function (n) {
            n.remove();
        });
        var run = 0;
        var paused = false;
        var heroOn = false;
        var typing = null;
        // While paused, off screen or in a hidden tab the replay holds with
        // no timer running: the step that found it held parks itself here,
        // and whatever lifts the hold (the pause button, the observer, the
        // tab coming back) calls resume().
        var held = null;
        var holding = function () {
            return paused || !heroOn || document.hidden;
        };
        var resume = function () {
            if (!held || holding()) return;
            var go = held;
            held = null;
            go();
        };
        var wait = function (ms, id) {
            return new Promise(function (resolve, reject) {
                var left = ms;
                (function tick() {
                    if (id !== run) return reject(new Error("stale"));
                    if (holding()) {
                        held = tick;
                        return;
                    }
                    if (left <= 0) return resolve();
                    var step = Math.min(200, left);
                    left -= step;
                    setTimeout(tick, step);
                })();
            });
        };
        var follow = function () {
            thread.scrollTo({ top: thread.scrollHeight, behavior: "smooth" });
        };
        var push = function (node) {
            if (typing) {
                typing.remove();
                typing = null;
            }
            node.classList.add("lp-new");
            thread.appendChild(node);
            follow();
        };
        var showTyping = function () {
            typing = document.createElement("div");
            typing.className = "lp-typing lp-new";
            typing.setAttribute("aria-hidden", "true");
            typing.innerHTML = "<span></span><span></span><span></span>";
            thread.appendChild(typing);
            follow();
        };
        var setPaused = function (p) {
            paused = p;
            resume();
            if (!pauseBtn) return;
            pauseBtn.setAttribute("aria-pressed", p ? "true" : "false");
            var icon = pauseBtn.querySelector("i");
            if (icon)
                icon.className = p ? "fa-solid fa-play" : "fa-solid fa-pause";
        };
        var play = async function () {
            var id = ++run;
            // A run parked mid-replay ends here (its step sees it is stale).
            if (held) {
                var stale = held;
                held = null;
                stale();
            }
            // Back to the first exchange as rendered; it is never removed.
            while (thread.children.length > heroKeep)
                thread.lastElementChild.remove();
            typing = null;
            thread.setAttribute("aria-busy", "true");
            setPaused(false);
            if (pauseBtn) pauseBtn.hidden = false;
            if (replayBtn) replayBtn.hidden = true;
            try {
                for (var i = 0; i < script.length; i++) {
                    var item = script[i];
                    var kind = item.getAttribute("data-kind");
                    var node = item.cloneNode(true);
                    if (kind === "user") {
                        await wait(500, id);
                        push(node);
                        await wait(900, id);
                        showTyping();
                        await wait(900, id);
                    } else if (kind === "photo") {
                        await wait(500, id);
                        push(node);
                        await wait(700, id);
                        showTyping();
                        await wait(1100, id);
                    } else if (kind === "card") {
                        // A card sits between a turn and its reply, so the
                        // reply is still being written once it lands.
                        push(node);
                        await wait(1400, id);
                        showTyping();
                        await wait(700, id);
                    } else {
                        push(node);
                        await wait(2600, id);
                    }
                }
            } catch (e) {
                return;
            }
            thread.removeAttribute("aria-busy");
            if (pauseBtn) pauseBtn.hidden = true;
            if (replayBtn) replayBtn.hidden = false;
        };
        if (pauseBtn)
            pauseBtn.addEventListener("click", function () {
                setPaused(!paused);
            });
        if (replayBtn)
            replayBtn.addEventListener("click", function () {
                play();
            });
        // Starts the first time the thread is on screen; after that, being
        // scrolled away only holds the replay where it is.
        var started = false;
        new IntersectionObserver(
            function (entries) {
                var e = entries[entries.length - 1];
                heroOn = e.isIntersecting;
                thread.classList.toggle("lp-off", !heroOn);
                resume();
                if (started || e.intersectionRatio < 0.4) return;
                started = true;
                play();
            },
            { threshold: [0, 0.4] },
        ).observe(thread);
        document.addEventListener("visibilitychange", resume);
    }
    if (
        thread &&
        script.length &&
        !reduceMotion &&
        "IntersectionObserver" in window
    )
        initHeroReplay();

    // ---------- examples carousel ----------
    var exTabs = [].slice.call(
        document.querySelectorAll("#ex-tabs [role=tab]"),
    );
    var exPanels = [].slice.call(document.querySelectorAll(".lp-ex-panel"));
    var exRing = document.getElementById("ex-ring");
    var exStrip = document.getElementById("ex-tabs");
    var exCount = document.getElementById("ex-count");
    var exBox = document.getElementById("try-carousel");
    var exIdx = 0;
    // Placing the ring reads layout, so it never runs while the page is
    // still loading: not until #try is near the screen, and then at most
    // once a frame with every read done before any write.
    var ringReady = false;
    var ringFrame = 0;
    var ringScroll = false;
    function placeRing(scroll) {
        if (scroll) ringScroll = true;
        if (!ringReady || ringFrame) return;
        ringFrame = requestAnimationFrame(function () {
            ringFrame = 0;
            var tab = exTabs[exIdx];
            var doScroll = ringScroll;
            ringScroll = false;
            if (!tab) return;
            // Reads.
            var x = tab.offsetLeft;
            var y = tab.offsetTop;
            var w = tab.offsetWidth;
            var stripW = exStrip ? exStrip.clientWidth : 0;
            var overflows = exStrip && exStrip.scrollWidth > stripW;
            // Writes.
            if (exRing) {
                exRing.style.transform = "translate(" + x + "px," + y + "px)";
                exRing.style.borderColor = tab.getAttribute("data-c");
                exRing.style.opacity = "1";
            }
            if (doScroll && overflows)
                exStrip.scrollTo({
                    left: x - (stripW - w) / 2,
                    behavior: reduceMotion ? "auto" : "smooth",
                });
        });
    }
    // Every slide's widget card but the first ships apart from the page
    // (scripts/gen-index.ts, EXAMPLE_CARDS_DIR): a JSON array of card markup
    // whose URL is the carousel's data-cards. Its slots wait empty
    // (.lp-card-slot[data-card], hidden by :empty) inside panels that are
    // themselves hidden, so a card arriving moves nothing on screen. Fetched
    // once #try is within a screen or so, or as soon as a tab is used; a
    // failed fetch is tried again on the next tab change.
    var cardsUrl = exBox ? exBox.getAttribute("data-cards") : null;
    var cardsState = cardsUrl ? 0 : 2; // 0 not asked, 1 loading, 2 done
    var cardsRetries = 0;
    // A card is a declarative shadow root, which innerHTML would leave as an
    // inert <template>: setHTMLUnsafe parses it as the page's parser did,
    // and where that is missing the template is attached by hand.
    function mountCard(slot, html) {
        if (slot.setHTMLUnsafe) {
            slot.setHTMLUnsafe(html);
            return;
        }
        slot.innerHTML = html;
        [].slice
            .call(slot.querySelectorAll("template[shadowrootmode]"))
            .forEach(function (t) {
                var host = t.parentNode;
                if (!host.attachShadow || host.shadowRoot) return;
                var root = host.attachShadow({
                    mode: t.getAttribute("shadowrootmode"),
                    clonable: true,
                });
                root.appendChild(t.content);
                host.removeChild(t);
            });
    }
    function loadCards() {
        if (cardsState) return;
        cardsState = 1;
        fetch(cardsUrl)
            .then(function (r) {
                if (!r.ok) throw new Error(String(r.status));
                return r.json();
            })
            .then(function (cards) {
                [].slice
                    .call(document.querySelectorAll(".lp-card-slot[data-card]"))
                    .forEach(function (slot) {
                        var html = cards[+slot.getAttribute("data-card")];
                        if (typeof html !== "string") return;
                        mountCard(slot, html);
                        slot.removeAttribute("data-card");
                    });
                cardsState = 2;
            })
            .catch(function () {
                // Try again a little later (and whenever the connection
                // returns), so the visible slide gets its card without
                // another tab change.
                cardsState = 0;
                if (cardsRetries++ < 3)
                    setTimeout(loadCards, 3000 * cardsRetries);
            });
    }
    window.addEventListener("online", loadCards);
    function showExample(i, focus) {
        if (!exTabs.length) return;
        loadCards();
        exIdx = (i + exTabs.length) % exTabs.length;
        exTabs.forEach(function (t, k) {
            var on = k === exIdx;
            t.setAttribute("aria-selected", on ? "true" : "false");
            t.tabIndex = on ? 0 : -1;
        });
        exPanels.forEach(function (p, k) {
            p.classList.toggle("is-on", k === exIdx);
        });
        var tab = exTabs[exIdx];
        if (exBox) {
            exBox.style.setProperty("--c", tab.getAttribute("data-c"));
            exBox.style.setProperty("--c-icon", tab.getAttribute("data-ci"));
        }
        if (exCount) exCount.textContent = pad2(exIdx + 1);
        // A click or key means the section is in use, whatever the observer
        // has seen so far.
        ringReady = true;
        placeRing(true);
        if (focus) tab.focus();
    }
    exTabs.forEach(function (t, k) {
        t.addEventListener("click", function () {
            showExample(k, false);
        });
        t.addEventListener("keydown", function (e) {
            var go =
                e.key === "ArrowRight"
                    ? 1
                    : e.key === "ArrowLeft"
                      ? -1
                      : e.key === "Home"
                        ? -exIdx
                        : e.key === "End"
                          ? exTabs.length - 1 - exIdx
                          : 0;
            if (!go) return;
            e.preventDefault();
            showExample(exIdx + go, true);
        });
    });
    document.querySelectorAll("[data-ex-dir]").forEach(function (b) {
        b.addEventListener("click", function () {
            showExample(
                exIdx + (b.getAttribute("data-ex-dir") === "next" ? 1 : -1),
                false,
            );
        });
    });
    // The first slide's state (selected tab, panel, colours, counter) is
    // already in the markup, so loading only owes the ring its position.
    function initExamples() {
        var startRing = function () {
            ringReady = true;
            placeRing(false);
        };
        var exSec = document.getElementById("try");
        if ("IntersectionObserver" in window && exSec) {
            var nearTry = new IntersectionObserver(
                function (entries) {
                    if (!entries[entries.length - 1].isIntersecting) return;
                    nearTry.disconnect();
                    startRing();
                },
                { rootMargin: "200px 0px" },
            );
            nearTry.observe(exSec);
            // Wider than the ring's margin: the cards are a download, and
            // should be in before the reader gets to the tabs.
            var cardsNear = new IntersectionObserver(
                function (entries) {
                    if (!entries[entries.length - 1].isIntersecting) return;
                    cardsNear.disconnect();
                    loadCards();
                },
                { rootMargin: "150% 0px" },
            );
            cardsNear.observe(exSec);
        } else if (document.readyState === "complete") {
            startRing();
            loadCards();
        } else {
            window.addEventListener("load", function () {
                startRing();
                loadCards();
            });
        }
        window.addEventListener("resize", function () {
            placeRing(false);
        });
        if (document.fonts && document.fonts.ready)
            document.fonts.ready.then(function () {
                placeRing(false);
            });
    }
    if (exTabs.length) initExamples();

    // ---------- recent Patreon posts ----------
    var patreonBlock = document.getElementById("patreon-updates");
    var patreonGrid = document.getElementById("patreon-grid");
    if (patreonBlock && patreonGrid) {
        fetch("/api/patreon-posts")
            .then(function (r) {
                return r.ok ? r.json() : [];
            })
            .then(function (posts) {
                if (!posts || !posts.length) return;
                var pager = document.getElementById("patreon-pager");
                var dots = document.getElementById("patreon-dots");
                var prev = document.querySelector('[data-posts-dir="prev"]');
                var next = document.querySelector('[data-posts-dir="next"]');
                var linkLabel = patreonGrid.getAttribute("data-link-label");
                var dotLabel = dots ? dots.getAttribute("data-dot-label") : "";
                var page = 0;
                var per = 3;
                function perPage() {
                    var w = window.innerWidth;
                    return w < 700 ? 1 : w < 1000 ? 2 : 3;
                }
                function card(p) {
                    var a = document.createElement("a");
                    a.href = p.url;
                    a.target = "_blank";
                    a.rel = "noopener noreferrer";
                    a.className = "lp-post";
                    var title = document.createElement("b");
                    title.textContent = p.title;
                    a.appendChild(title);
                    if (p.preview) {
                        var preview = document.createElement("span");
                        preview.className = "lp-post-preview";
                        preview.textContent = p.preview;
                        a.appendChild(preview);
                    }
                    var more = document.createElement("span");
                    more.className = "lp-post-link";
                    more.textContent = linkLabel;
                    var icon = document.createElement("i");
                    icon.className = "fa-solid fa-arrow-up-right-from-square";
                    icon.setAttribute("aria-hidden", "true");
                    more.appendChild(icon);
                    a.appendChild(more);
                    return a;
                }
                function render() {
                    var pages = Math.ceil(posts.length / per);
                    page = Math.min(page, pages - 1);
                    patreonGrid.style.setProperty("--per", per);
                    patreonGrid.textContent = "";
                    posts
                        .slice(page * per, page * per + per)
                        .forEach(function (p) {
                            patreonGrid.appendChild(card(p));
                        });
                    if (!pager) return;
                    pager.hidden = pages < 2;
                    if (prev) prev.disabled = page === 0;
                    if (next) next.disabled = page >= pages - 1;
                    if (!dots) return;
                    dots.textContent = "";
                    for (var k = 0; k < pages; k++) {
                        var b = document.createElement("button");
                        b.type = "button";
                        b.setAttribute("aria-label", dotLabel + " " + (k + 1));
                        if (k === page) b.setAttribute("aria-current", "true");
                        b.appendChild(document.createElement("span"));
                        (function (to) {
                            b.addEventListener("click", function () {
                                page = to;
                                render();
                            });
                        })(k);
                        dots.appendChild(b);
                    }
                }
                if (prev)
                    prev.addEventListener("click", function () {
                        page = Math.max(0, page - 1);
                        render();
                    });
                if (next)
                    next.addEventListener("click", function () {
                        page = page + 1;
                        render();
                    });
                window.addEventListener("resize", function () {
                    var p = perPage();
                    if (p === per) return;
                    page = Math.floor((page * per) / p);
                    per = p;
                    render();
                });
                per = perPage();
                render();
                patreonBlock.hidden = false;
            })
            .catch(function () {});
    }
})();
