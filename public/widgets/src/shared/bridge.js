// Shared MCP Apps host bridge for every widget in this folder.
//
// Assembled inline into each widget at server startup (see src/widgets.ts) — the
// iframe CSP forbids external scripts, so there is no shared <script src>. Keep
// this the single source of truth for the iframe↔host handshake; per-widget code
// only supplies a config object to initWidget().
//
// initWidget(config) wires up:
//   - the JSON-RPC-over-postMessage handshake (ui/initialize with appInfo /
//     appCapabilities — NOT the MCP-core clientInfo / capabilities; strict hosts
//     like MCP Inspector silently drop a malformed request), the required
//     ui/notifications/initialized reply, and the ui/notifications/tool-result
//     listener that renders structuredContent (and hands render the result's
//     `_meta` as a second argument).
//   - height reporting (ui/notifications/size-changed) via a max-content measure
//     plus a debounced ResizeObserver, so the host grows the iframe to fit.
//   - theme handling (data-theme from the host context / notifications, plus the
//     ChatGPT Apps SDK window.openai globals path).
//   - an outbound request channel, so a widget can call tools on the server
//     (config.onReady → api.callTool). Measured against MCP Inspector: ~370ms
//     per call steady state, no per-call approval prompt.
//   - a no-host fallback that renders config.sample so the file previews on its own.
//   - the web dashboard host (hostInfo.name DASHBOARD_HOST_NAME, the page's own
//     card is the surface): no chat-only settings footer, and `host-framed` on
//     <html>, which base.css uses to drop the widget's own outer card.
//
// config = {
//   name:     string   // appInfo.name announced to the host
//   version?: string   // appInfo.version (default "1.0.0")
//   rootId?:  string   // element to render into (default "root")
//   loading:  string | (strings) => string
//                      // innerHTML shown while awaiting the first tool result;
//                      // a function gets the WIDGET_STRINGS entry for the
//                      // browser language (no payload locale exists yet)
//   coerce:   (payload) => data | null   // pull the widget's data out of a payload
//   render:   (data, meta) => void       // paint the widget from coerced data;
//                                        // meta is the CallToolResult's `_meta`
//                                        // object, or null when there is none
//   sample:   any                        // fallback data for standalone preview
//   sampleMeta?: object                  // `_meta` for that preview (default null)
//   onReady?: (api) => void              // after the handshake; api documented below
// }
//
// api = {
//   callTool(name, args?, opts?) => Promise<result>   // opts.timeoutMs, default 60s
//   canCallTools: boolean        // host advertised hostCapabilities.serverTools
//   hostCapabilities: object     // as reported by the host
//   hostContext: object          // theme, containerDimensions, ...
//   hostInfo: object             // { name, version } of the host
//   updateModelContext(text)     // push a short summary into the model's context; resolves true/false
// }
// The web dashboard's hostInfo.name (public/dashboard.js answers ui/initialize
// with it).
const DASHBOARD_HOST_NAME = "nutrition-mcp-dashboard";

// Whether a message is a JSON-RPC response (a result or an error, no method).
function bridgeIsResponse(d) {
    return (
        d.id != null &&
        d.method === undefined &&
        ("result" in d || "error" in d)
    );
}

function initWidget(config) {
    const rootId = config.rootId || "root";
    const root = () => document.getElementById(rootId);
    // Strings for text painted before any payload (the loading line, the
    // connect-failure notice): no structuredContent.locale exists yet, so
    // the browser language stands in. Read-only — the ambient T is left for
    // render() to set from the payload via setLocale().
    const preloadStrings = () => {
        let lang = null;
        try {
            lang = navigator.language;
        } catch (_) {}
        const loc = pickLocale(null, lang);
        return typeof stringsFor === "function"
            ? stringsFor(loc)
            : WIDGET_STRINGS[loc] || WIDGET_STRINGS.en;
    };

    function applyTheme(theme) {
        if (theme === "light" || theme === "dark") {
            document.documentElement.setAttribute("data-theme", theme);
        }
    }
    // Pull a theme hint out of whatever shape the host used.
    function themeFrom(obj) {
        if (!obj || typeof obj !== "object") return null;
        return (
            obj.theme ||
            obj.colorScheme ||
            obj.hostContext?.theme ||
            obj.styles?.theme ||
            obj.globals?.theme ||
            null
        );
    }
    function applyThemeFrom(obj) {
        const t = themeFrom(obj);
        if (t) applyTheme(t);
    }
    // Render, then append a small persistent note at the bottom explaining that
    // widget display is a user setting. render() replaces #root wholesale, so
    // the footer is re-appended after every paint. Skipped when a widget
    // deliberately renders nothing (e.g. meal-logged with no goals) so an empty
    // widget stays empty and the host collapses it.
    function paint(data, meta) {
        const shown = withHostLocale(data, meta, hostContext);
        last = { data, meta, locale: shown && shown.locale };
        config.render(shown, meta || null);
        painted = true;
        const el = root();
        if (!el || el.innerHTML.trim() === "") return;
        // The dashboard has no chat to "ask" in, and its own card frames this.
        if (isDashboardHost()) return;
        const foot = document.createElement("div");
        foot.setAttribute("data-widget-footer", "");
        // render() has just called setLocale(), so T is this payload's locale.
        foot.textContent = T.bridge.settingsFooter;
        foot.style.cssText =
            "margin-top:14px;padding-top:10px;" +
            "border-top:1px solid var(--panel-border);" +
            "font-size:11px;line-height:1.4;color:var(--text-dim);text-align:center;";
        el.appendChild(foot);
    }
    // `meta` is the CallToolResult's `_meta`: the one channel a tool can use
    // to hand the view something new without touching structuredContent,
    // which hosts validate against a CACHED outputSchema (so a new field there
    // fails the call for every client with a stale tools/list). The spec has
    // the host forward the full result in ui/notifications/tool-result, but
    // nothing guarantees `_meta` survives, so a template must treat it as
    // optional. Only a plain object counts; anything else becomes null.
    function isDashboardHost() {
        return !!hostInfo && hostInfo.name === DASHBOARD_HOST_NAME;
    }
    function metaOf(obj) {
        const m = obj && typeof obj === "object" ? obj._meta : null;
        return m && typeof m === "object" && !Array.isArray(m) ? m : null;
    }
    function show(payload, meta) {
        const data = config.coerce(payload);
        if (!data) return false;
        paint(data, meta || null);
        return true;
    }

    // ---- MCP Apps host bridge (JSON-RPC over postMessage) --------------
    // Critical: the host does NOT push tool data until the app announces
    // itself with a `ui/initialize` request and the handshake completes.
    // Without this, only the fallback sample below ever renders. The host
    // then sends `ui/notifications/tool-result` carrying structuredContent.
    // Spec: MCP Apps 2026-01-26.
    const host =
        window.parent && window.parent !== window ? window.parent : null;

    // One id space for every outbound request, and one pending map keyed by it.
    // Routing by pending id BEFORE anything else matters: a tools/call response
    // is a bare {id, result} with no `method`, so without this it would fall
    // through to the lenient payload branch and repaint the widget from the
    // response.
    // Ids are namespaced. The spec is SILENT on whether the app's and the host's
    // request ids share a space, and its own ui/resource-teardown example uses
    // id: 1 — the id ui/initialize would otherwise take. A string prefix removes
    // the collision entirely (JSON-RPC ids may be strings and hosts echo them
    // verbatim).
    let nextRequestId = 0;
    const pending = new Map();
    let painted = false;
    let hostContext = {};
    // The last painted payload, kept for repaintForHostLocale.
    let last = null;
    // A payload can be painted before ui/initialize is answered, so before the
    // host's language is known. Paint it again only when that changes it.
    function repaintForHostLocale() {
        if (!last) return;
        const next = withHostLocale(last.data, last.meta, hostContext);
        if (
            next !== last.data &&
            pickLocale(next.locale, null) !== pickLocale(last.locale, null)
        )
            paint(last.data, last.meta);
    }
    let hostCapabilities = {};
    let hostInfo = {};
    const warnedOrigins = new Set();

    function post(msg) {
        try {
            if (host) host.postMessage(msg, "*");
        } catch (_) {}
    }
    function notify(method, params) {
        post(
            params === undefined
                ? { jsonrpc: "2.0", method }
                : { jsonrpc: "2.0", method, params },
        );
    }
    function request(method, params, timeoutMs) {
        if (!host) return Promise.reject(new Error("no host"));
        const id = "app-" + ++nextRequestId;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                pending.delete(id);
                reject(
                    new Error(
                        method +
                            " timed out after " +
                            (timeoutMs || 60000) +
                            "ms",
                    ),
                );
            }, timeoutMs || 60000);
            pending.set(id, { resolve, reject, timer });
            post({ jsonrpc: "2.0", id, method, params: params || {} });
        });
    }

    // Report our content height so the host sizes the iframe to fit
    // (MCP Apps ui/notifications/size-changed). Without this the host
    // uses a default height and clips the widget. Measure the
    // document's natural (max-content) height, then restore.
    function sendSize() {
        if (!host) return;
        const el = document.documentElement;
        const prev = el.style.height;
        // Measure at the width the content is actually laid out at. A classic
        // scrollbar appears only when the iframe is shorter than the content and
        // takes ~15px from the layout width, so a measure taken before it shows
        // (wider, fewer wrapped lines) reports a height too short for the
        // narrower layout; the host then grows the iframe, the scrollbar goes
        // away, and the next measure is short again — the 604 <-> 585 seesaw
        // that clipped the import widget's footer. The gutter is reserved in
        // ensureStableGutter(), so the layout width never changes.
        el.style.height = "max-content";
        const height = Math.ceil(el.getBoundingClientRect().height);
        el.style.height = prev;
        notify("ui/notifications/size-changed", {
            width: Math.ceil(window.innerWidth),
            height,
        });
    }
    // Reserve the scrollbar gutter in the host iframe so the scrollbar's
    // presence never changes the layout width (see sendSize). Host only: the
    // standalone preview keeps the browser's default.
    function ensureStableGutter() {
        if (!host) return;
        document.documentElement.style.scrollbarGutter = "stable";
    }
    ensureStableGutter();
    if (host && typeof ResizeObserver !== "undefined") {
        let scheduled = false;
        const ro = new ResizeObserver(() => {
            if (scheduled) return;
            scheduled = true;
            requestAnimationFrame(() => {
                scheduled = false;
                sendSize();
            });
        });
        ro.observe(document.documentElement);
        ro.observe(document.body);
    }

    const api = {
        // Call a tool on the SAME server that served this widget. The host
        // forwards any non-ui/ method on to the server (MCP Apps 2026-01-26).
        // Resolves with the CallToolResult ({content, structuredContent,
        // isError}); rejects on a JSON-RPC error or a timeout. A host may
        // legitimately never answer, so the timeout is the only safety net.
        callTool(name, args, opts) {
            return request(
                "tools/call",
                { name, arguments: args || {} },
                (opts && opts.timeoutMs) || 60000,
            ).then((result) => {
                if (result && result.isError) {
                    const text =
                        (result.content &&
                            result.content[0] &&
                            result.content[0].text) ||
                        "tool reported an error";
                    const err = new Error(text);
                    err.toolResult = result;
                    throw err;
                }
                return result;
            });
        },
        // Push a short summary into the model's context. Tool results returned
        // to the app do NOT reach the model, so without this the model has no
        // idea what the widget did. Send summaries only, never row data — the
        // whole point of doing the work in here is keeping bulk data out of the
        // token stream. Hosts MAY defer this until the user's next message, so
        // the widget's own UI must stand alone.
        updateModelContext(text) {
            // A REQUEST with `content` ContentBlocks — not a notification, and
            // not `{text}`. A strict host validating the envelope drops the wrong
            // shape silently, so the model would simply never learn what the
            // widget did.
            return request(
                "ui/update-model-context",
                { content: [{ type: "text", text: String(text) }] },
                15000,
            ).then(
                // Resolves true once the host accepted the context and false
                // when it refused or never answered, so a caller can tell
                // the user only what actually reached the model.
                () => true,
                (e) => {
                    try {
                        console.warn(
                            "[widget] ui/update-model-context failed:",
                            e.message,
                        );
                    } catch (_) {}
                    return false;
                },
            );
        },
        canCallTools: false,
        hostCapabilities,
        hostContext,
        // Identifies the host ("MCP-UI Host", "Claude", ...). A SIBLING of
        // hostContext in the initialize result, not nested inside it.
        hostInfo,
    };

    // Say once per origin that a message from another window was dropped.
    function warnForeignMessage(event) {
        // Per-origin and capped, not one-shot: extensions and devtools
        // bridges post into the page routinely, and a single shared flag
        // would let the first of those silence every genuine rejection —
        // leaving a widget stuck on "Loading…" with an empty console.
        const origin = event.origin || "(opaque)";
        if (warnedOrigins.size < 5 && !warnedOrigins.has(origin)) {
            warnedOrigins.add(origin);
            try {
                console.warn(
                    "[widget] ignoring postMessage from a non-host window",
                    {
                        origin,
                        method: event.data && event.data.method,
                        id: event.data && event.data.id,
                    },
                );
            } catch (_) {}
        }
    }
    // Resolve or reject the outbound request this response answers.
    function settleRequest(d) {
        const entry = pending.get(d.id);
        // A duplicate, or a late answer after our timeout already fired, has
        // no pending entry. Swallow it rather than letting it fall through to
        // the payload branch and repaint the widget.
        if (!entry) return;
        pending.delete(d.id);
        clearTimeout(entry.timer);
        if (d.error) {
            entry.reject(
                new Error(
                    (d.error && d.error.message) || "host returned an error",
                ),
            );
        } else {
            entry.resolve(d.result);
        }
    }
    // A host notification or request: take its theme, paint a tool result, and
    // answer a request.
    function handleHostMethod(d) {
        const p = d.params || {};
        applyThemeFrom(p);
        if (d.method.endsWith("tool-result")) {
            show(p.structuredContent || p, metaOf(p));
        }
        // A host REQUEST (it has an id) needs an answer: for
        // ui/resource-teardown the host SHOULD wait for one before tearing
        // the resource down, so silence risks losing the view.
        if (d.id != null) {
            post({ jsonrpc: "2.0", id: d.id, result: {} });
        }
    }

    window.addEventListener("message", (event) => {
        // Only the host may drive this widget. window.parent.frames is reachable
        // cross-origin, so any sibling iframe on the host page could otherwise
        // forge a tool-result and repaint us with data of its choosing — which
        // matters when the render IS a confirmation step.
        if (host && event.source !== host) {
            warnForeignMessage(event);
            return;
        }
        const d = event.data;
        if (!d || typeof d !== "object") return;

        // 1. Response to one of OUR requests (ui/initialize, tools/call, ...).
        //    The absence of `method` plus the presence of result/error is what
        //    makes this a response. Matching on the id alone would swallow a
        //    host→app REQUEST that reuses one of our ids and resolve the pending
        //    promise with undefined — and the spec's own ui/resource-teardown
        //    example uses id 1, the id ui/initialize would otherwise hold.
        if (bridgeIsResponse(d)) {
            settleRequest(d);
            return;
        }

        // 2. Host notifications AND host→app requests — both carry `method`.
        if (typeof d.method === "string") {
            handleHostMethod(d);
            return;
        }

        // 3. Lenient fallback: a host/tool that posts the payload bare. Kept for
        //    host compatibility, but it must never swallow JSON-RPC traffic —
        //    an unmatched response (a late answer after our timeout, say) is not
        //    widget data.
        //    Deliberately narrower than "has an id": a tool's own payload may
        //    legitimately carry a top-level `id`, and discarding those would be a
        //    latent trap. Only a JSON-RPC envelope is rejected.
        if ("jsonrpc" in d || ("id" in d && ("result" in d || "error" in d))) {
            return;
        }
        applyThemeFrom(d);
        show(d.structuredContent || d, metaOf(d));
    });

    function notifyReady() {
        if (typeof config.onReady === "function") {
            try {
                config.onReady(api);
            } catch (_) {}
        }
    }
    // Keep what the host said about itself in its ui/initialize result.
    function adoptHost(r) {
        hostContext = r.hostContext || {};
        hostCapabilities = r.hostCapabilities || r.capabilities || {};
        hostInfo = r.hostInfo || r.serverInfo || {};
        api.hostContext = hostContext;
        api.hostCapabilities = hostCapabilities;
        api.hostInfo = hostInfo;
        api.canCallTools = !!hostCapabilities.serverTools;
        if (isDashboardHost())
            document.documentElement.classList.add("host-framed");
    }
    function showConnectFailure(e) {
        // A host that never answers ui/initialize will also never send a
        // tool result, so the widget would sit on "Loading…" forever with
        // nothing in the console. Say so, in the console and on screen —
        // this exact silence has cost debugging time before.
        try {
            console.warn("[widget] ui/initialize failed:", e.message);
        } catch (_) {}
        const el = root();
        if (el && !painted) {
            el.innerHTML =
                '<div class="empty"><div class="big">⚠</div><div>' +
                esc(preloadStrings().bridge.connectFailed) +
                "</div></div>";
        }
    }
    // ChatGPT Apps SDK compatibility: data/theme may be exposed on a
    // global and refreshed via a custom event instead of postMessage.
    function followOpenAiGlobals() {
        try {
            if (window.openai) {
                if (window.openai.theme) applyTheme(window.openai.theme);
                // toolResponseMetadata is the Apps SDK's name for `_meta`.
                if (window.openai.toolOutput)
                    show(
                        window.openai.toolOutput,
                        metaOf({ _meta: window.openai.toolResponseMetadata }),
                    );
            }
            window.addEventListener("openai:set_globals", (e) => {
                const g = e.detail?.globals || e.detail || {};
                applyThemeFrom(g);
                if (g.toolOutput)
                    show(
                        g.toolOutput,
                        metaOf({
                            _meta:
                                g.toolResponseMetadata ||
                                (window.openai &&
                                    window.openai.toolResponseMetadata),
                        }),
                    );
            });
        } catch (_) {}
    }

    if (host) {
        // Brief loading state until the host delivers the tool result.
        root().innerHTML =
            typeof config.loading === "function"
                ? config.loading(preloadStrings())
                : config.loading;

        // Announce the app so the host starts delivering tool data.
        // Field names MUST match the McpUiInitializeRequest schema exactly
        // (appInfo / appCapabilities — NOT the MCP-core clientInfo /
        // capabilities); strict hosts validate this request and silently
        // drop it if the shape is wrong, leaving the iframe on "Loading…".
        request(
            "ui/initialize",
            {
                protocolVersion: "2026-01-26",
                appInfo: {
                    name: config.name,
                    version: config.version || "1.0.0",
                },
                appCapabilities: {},
            },
            15000,
        )
            .then((result) => {
                // FIRST: strict hosts withhold the tool result until they get
                // this, so it must not sit behind any code that could throw.
                notify("ui/notifications/initialized");

                const r = result || {};
                adoptHost(r);
                // themeFrom already probes obj.hostContext?.theme.
                applyThemeFrom(r);
                repaintForHostLocale();

                notifyReady();
            })
            .catch(showConnectFailure);

        followOpenAiGlobals();
    } else {
        // Opened directly in a browser (no host) — render the sample so the
        // file is previewable on its own.
        paint(
            window.__WIDGET_DATA__ || config.sample,
            window.__WIDGET_DATA__
                ? metaOf({ _meta: window.__WIDGET_META__ })
                : metaOf({ _meta: config.sampleMeta }),
        );
        notifyReady();
    }
}

// The user's display preferences the tool sent in its `_meta` under this key
// (WIDGET_PREFS_META_KEY in src/widgets.ts), or null: no `_meta`, no
// preference set, or an unknown version.
function widgetPrefs(meta) {
    const p =
        meta && typeof meta === "object"
            ? meta["nutrition-mcp.com/widget-prefs"]
            : null;
    return p && typeof p === "object" && p.v === 1 ? p : null;
}

// The payload with the host's language in place of its `locale`, for a user who
// never saved one: the server sends "en" for them as well, and marks it with
// `locale_unset`. The browser's language stands in for a host that reports
// none, as it does for the loading line. pickLocale turns a language the
// widgets are not translated into to English.
function withHostLocale(data, meta, hostContext) {
    const p = widgetPrefs(meta);
    if (!p || p.locale_unset !== true) return data;
    if (!data || typeof data !== "object" || Array.isArray(data)) return data;
    let locale = hostContext && hostContext.locale;
    try {
        // window.openai is ChatGPT's own bridge, which reports a locale too.
        locale =
            locale ||
            (window.openai && window.openai.locale) ||
            navigator.language;
    } catch (_) {}
    return Object.assign({}, data, { locale: locale || "en" });
}

// Whether this result asks the widget to open expanded: the user turned on
// set_widget_display's `expanded`. A template calls it from render() with the `meta` argument and starts at its
// first expanded level (what one tap on Show more gives). Anything else — no
// `_meta`, an unknown version, a non-true value — opens collapsed, as before.
function startExpanded(meta) {
    const p = widgetPrefs(meta);
    return !!p && p.expanded === true;
}

// The nutrients the user pinned on the meal card (set_widget_display's
// `pinned_metrics`), as payload field names in display order. nvMount drops
// any name it has no row for.
function pinnedKeys(meta) {
    const p = widgetPrefs(meta);
    return p && Array.isArray(p.pinned) ? p.pinned.slice(0, 3) : [];
}
