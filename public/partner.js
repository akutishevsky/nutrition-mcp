/* nutrition-mcp.com — the meal partner page (/partner).
   The page (scripts/gen-partner.ts) is a static shell; this file builds
   everything in #pt-app from the cookie-authenticated JSON API under
   /api/dashboard/partner: invite a partner, accept an invite, see, rename or
   disconnect the one you have.

   Rules this file keeps:
   - An invite link is /partner#invite=<token>. The fragment is never sent to
     a server; it is moved to sessionStorage (this tab only) and wiped from
     the address bar before anything else, survives the trip through sign-in
     there, and after that leaves the browser only in a POST body.
   - No innerHTML with data, ever: every node is built with createElement and
     filled with textContent. The other person wrote the names shown here.
   - Every POST carries the csrf from GET /api/dashboard/session. One that
     changes something is never sent again after a csrf refusal: that is the
     sign of another session, maybe another account, than the panel shows.
   - A panel that replaces another after the user did something takes focus on
     its heading; a first load never moves focus.
   Theme, the sheet menu and the language switcher are public/site.js's. */
(function () {
    "use strict";

    var TOKEN_KEY = "partner-invite";

    /* ------------------------------------------------------------------ */
    /* the invite in the address bar, first of all                          */
    /* ------------------------------------------------------------------ */

    // `stored` is false when the browser keeps no sessionStorage for the
    // site: the token then lives in this page only, not through sign-in.
    var invite = { token: null, stored: false };
    function keepToken(token) {
        invite.token = token;
        try {
            if (token) sessionStorage.setItem(TOKEN_KEY, token);
            else sessionStorage.removeItem(TOKEN_KEY);
            invite.stored = true;
        } catch (e) {
            invite.stored = false;
        }
    }
    /** Moves a token out of the fragment; true when there was one. */
    function takeFragment() {
        var m = /^#invite=(.*)$/.exec(location.hash);
        if (!m) return false;
        history.replaceState(null, "", location.pathname + location.search);
        // The server decides what a valid token is; this only bounds it.
        keepToken(m[1].slice(0, 200) || "-");
        return true;
    }
    if (!takeFragment()) {
        try {
            invite.token = sessionStorage.getItem(TOKEN_KEY);
            invite.stored = true;
        } catch (e) {}
    }

    var cfgEl = document.getElementById("partner-strings");
    var mount = document.getElementById("pt-app");
    var statusEl = document.getElementById("pt-status");
    var liveEl = document.getElementById("pt-live");
    if (!cfgEl || !mount || !statusEl || !liveEl) return;
    var CFG = JSON.parse(cfgEl.textContent || "{}");
    var S = CFG.strings;
    // British English for "en", as on the dashboard.
    var FMT_LOCALE = CFG.lang === "en" ? "en-GB" : CFG.lang;
    var API = "/api/dashboard/partner";

    /* ------------------------------------------------------------------ */
    /* small helpers                                                        */
    /* ------------------------------------------------------------------ */

    function el(tag, attrs, kids) {
        var n = document.createElement(tag);
        if (attrs) {
            Object.keys(attrs).forEach(function (k) {
                var v = attrs[k];
                if (v == null || v === false) return;
                if (k === "class") n.className = v;
                else if (k === "text") n.textContent = v;
                else if (k === "on")
                    Object.keys(v).forEach(function (ev) {
                        n.addEventListener(ev, v[ev]);
                    });
                else n.setAttribute(k, v === true ? "" : String(v));
            });
        }
        return add(n, kids);
    }
    function add(n, kids) {
        if (kids == null || kids === false) return n;
        if (!Array.isArray(kids)) kids = [kids];
        kids.forEach(function (k) {
            if (k == null || k === false) return;
            if (Array.isArray(k)) add(n, k);
            else if (typeof k === "string")
                n.appendChild(document.createTextNode(k));
            else n.appendChild(k);
        });
        return n;
    }
    function clear(n) {
        while (n.firstChild) n.removeChild(n.firstChild);
        return n;
    }
    function icon(cls) {
        return el("i", { class: cls, "aria-hidden": "true" });
    }
    /** A string with {tokens} as child nodes. A name goes in its own <bdi>,
     *  so one written right to left cannot reorder the sentence around it. */
    function rich(str, vars) {
        return String(str)
            .split(/(\{\w+\})/)
            .map(function (part) {
                var m = /^\{(\w+)\}$/.exec(part);
                if (!m || !vars || vars[m[1]] == null) return part;
                return m[1] === "name"
                    ? el("bdi", { text: vars.name })
                    : String(vars[m[1]]);
            });
    }
    function fmt(iso, opts) {
        var d = new Date(iso);
        if (isNaN(d.getTime())) return "";
        return new Intl.DateTimeFormat(FMT_LOCALE, opts).format(d);
    }
    function fmtExpiry(iso) {
        return fmt(iso, {
            weekday: "short",
            day: "numeric",
            month: "short",
            hour: "2-digit",
            minute: "2-digit",
        });
    }

    /** Read out by screen readers, shown nowhere. */
    function say(text) {
        liveEl.textContent = "";
        setTimeout(function () {
            liveEl.textContent = text;
        }, 50);
    }
    /** The green line over the panels, after something was done. */
    function setStatus(text) {
        statusEl.textContent = text || "";
        if (text) say(text);
    }

    /* ------------------------------------------------------------------ */
    /* API                                                                  */
    /* ------------------------------------------------------------------ */

    var csrf = "";
    // The csrf read under way, if any. Only the newest one counts.
    var csrfPending = null;

    function request(path, opts) {
        opts.credentials = "same-origin";
        opts.cache = "no-store";
        opts.headers = opts.headers || {};
        opts.headers.accept = "application/json";
        return fetch(path, opts).then(
            function (r) {
                return r
                    .json()
                    .catch(function () {
                        return null;
                    })
                    .then(function (j) {
                        if (r.ok && j && j.ok === true) return j;
                        var e = new Error("request failed");
                        e.code =
                            (j && j.error) ||
                            (r.status === 401
                                ? "unauthenticated"
                                : r.status === 429
                                  ? "rate_limited"
                                  : r.status >= 502
                                    ? "unavailable"
                                    : "server_error");
                        e.body = j;
                        throw e;
                    });
            },
            function () {
                var e = new Error("network");
                e.code = "unavailable";
                throw e;
            },
        );
    }

    // The csrf needs only the cookie, so the session endpoint sends it even
    // with a 503. Filling it in is also what shows the Sign out buttons.
    function loadCsrf() {
        var p = request("/api/dashboard/session", {})
            .catch(function (e) {
                if (e.code === "unauthenticated") throw e;
                if (e.body && e.body.csrf) return e.body;
                throw e;
            })
            .then(function (j) {
                if (csrfPending !== p) return;
                csrf = typeof j.csrf === "string" ? j.csrf : "";
                signOutForms(!!csrf);
            });
        csrfPending = p;
        var settled = function () {
            if (csrfPending === p) csrfPending = null;
        };
        p.then(settled, settled);
        return p;
    }
    function signOutForms(shown) {
        document.querySelectorAll("[data-dash-csrf]").forEach(function (i) {
            i.value = shown ? csrf : "";
            if (i.form) i.form.hidden = !shown;
        });
    }

    function send(path, body) {
        return request(API + path, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(Object.assign({ csrf: csrf }, body)),
        });
    }
    function coded(code) {
        var e = new Error(code);
        e.code = code;
        return e;
    }
    /** A POST that changes nothing the user decided on: a fresh csrf is asked
     *  for when there is none. */
    function ask(path, body) {
        return (csrf ? Promise.resolve() : csrfPending || loadCsrf()).then(
            function () {
                return send(path, body);
            },
        );
    }
    /** A POST the user pressed a button for. A csrf refusal means the browser
     *  signed in again since this panel was built, possibly to another
     *  account, so the press was not about what this session holds: the panel
     *  is built anew and the request is not repeated. It rejects with
     *  "outdated", and run() says so. */
    function post(path, body) {
        // With no csrf and none on its way, one fetched now could already be
        // another session's: the same case.
        var ready = csrf
            ? Promise.resolve()
            : csrfPending || Promise.reject(coded("forbidden"));
        return ready
            .then(function () {
                return send(path, body);
            })
            .catch(function (e) {
                if (e.code !== "forbidden") throw e;
                return loadCsrf()
                    .then(function () {
                        return load(true);
                    })
                    .then(function () {
                        throw coded("outdated");
                    });
            });
    }

    function errorText(e) {
        if (e.code === "rate_limited") return S.errors.rateLimited;
        if (e.code === "unavailable") return S.errors.unavailable;
        if (e.code === "invalid_name") return S.errors.nameInvalid;
        return S.errors.generic;
    }

    /* ------------------------------------------------------------------ */
    /* panel parts                                                          */
    /* ------------------------------------------------------------------ */

    /** Puts `nodes` on the page. With `focus`, its first heading takes it. */
    function show(nodes, focus) {
        add(clear(mount), nodes);
        mount.removeAttribute("aria-busy");
        if (!focus) return;
        var h = mount.querySelector("h2");
        if (h) h.focus();
    }
    function heading(kids) {
        return el("h2", { tabindex: "-1" }, kids);
    }
    function card(kids, cls) {
        return el(
            "section",
            { class: "nm-card pt-card" + (cls ? " " + cls : "") },
            kids,
        );
    }
    function button(cls, label, onClick, type) {
        return el(
            "button",
            {
                type: type || "button",
                class: "nm-btn " + cls,
                on: onClick ? { click: onClick } : null,
            },
            label,
        );
    }
    function acts(kids) {
        return el("div", { class: "pt-acts" }, kids);
    }
    function errorLine(id) {
        return el("p", { class: "pt-err", id: id, role: "alert" });
    }

    /** Runs one request from `btn`: its label turns into `busyLabel`, a second
     *  press does nothing, and it never loses focus (so no `disabled`). A
     *  lost session goes to the signed-out panel; any other error goes to
     *  `onError`, or into `errEl` as text. */
    var working = false;
    function run(btn, busyLabel, errEl, work, onError) {
        if (working) return;
        working = true;
        setStatus("");
        errEl.textContent = "";
        var label = [].slice.call(btn.childNodes);
        clear(btn).textContent = busyLabel;
        btn.setAttribute("aria-disabled", "true");
        var done = function () {
            working = false;
            add(clear(btn), label);
            btn.removeAttribute("aria-disabled");
        };
        work().then(done, function (e) {
            done();
            if (e.code === "unauthenticated") return showSignedOut(true);
            if (e.code === "outdated") return sayOutdated();
            // Paired with someone else since this panel was built.
            if (e.code === "partner_changed")
                return load(true).then(sayOutdated);
            if (onError && onError(e)) return;
            errEl.textContent = errorText(e);
        });
    }

    function sayOutdated() {
        if (view !== "signedout") setStatus(S.errors.outdated);
    }

    /** One labelled name field in a form. `submit(name)` gets a trimmed,
     *  non-empty name; the form shows its own errors under the field. */
    var fieldSeq = 0;
    function nameForm(opts) {
        var id = "pt-name-" + ++fieldSeq;
        var err = errorLine(id + "-err");
        var input = el("input", {
            id: id,
            name: "name",
            type: "text",
            maxlength: 40,
            autocomplete: opts.autocomplete || "off",
            "aria-describedby": id + "-hint " + id + "-err",
            on: {
                input: function () {
                    input.removeAttribute("aria-invalid");
                    err.textContent = "";
                },
            },
        });
        if (opts.value) input.value = opts.value;
        var bad = function (text) {
            input.setAttribute("aria-invalid", "true");
            err.textContent = text;
            input.focus();
        };
        var btn = button("nm-btn-acc", opts.button, null, "submit");
        var form = el(
            "form",
            {
                class: "pt-form",
                novalidate: true,
                on: {
                    submit: function (e) {
                        e.preventDefault();
                        if (working) return;
                        var name = input.value.trim();
                        if (!name) return bad(S.errors.nameRequired);
                        run(
                            btn,
                            opts.busy,
                            err,
                            function () {
                                return opts.submit(name);
                            },
                            function (x) {
                                if (x.code === "invalid_name") {
                                    bad(S.errors.nameInvalid);
                                    return true;
                                }
                                return opts.onError ? opts.onError(x) : false;
                            },
                        );
                    },
                },
            },
            [
                el("div", { class: "pt-field" }, [
                    el("label", { for: id }, opts.label),
                    input,
                    el("p", { class: "pt-hint", id: id + "-hint" }, opts.hint),
                    err,
                ]),
                acts([btn, opts.extra]),
            ],
        );
        form.nameInput = input;
        return form;
    }

    function shareList(part, tint, iconCls) {
        return el("div", { class: tint }, [
            el("h3", null, [icon(iconCls), part.title]),
            el(
                "ul",
                null,
                part.items.map(function (t) {
                    return el("li", { text: t });
                }),
            ),
        ]);
    }
    function shareGrid() {
        return el("div", { class: "pt-share" }, [
            shareList(S.shared.see, "nm-c-wat", "fa-solid fa-eye"),
            shareList(S.shared.can, "nm-c-car", "fa-solid fa-plus"),
            shareList(S.shared.private, "nm-c-pro", "fa-solid fa-lock"),
        ]);
    }
    function shareCard() {
        return card([el("h2", { text: S.shared.title }), shareGrid()]);
    }

    /* ------------------------------------------------------------------ */
    /* states                                                               */
    /* ------------------------------------------------------------------ */

    /** What is on screen. "invite" and "paired" panels check themselves when
     *  the tab comes back: the other person, or another tab, may have changed
     *  things. `shown` is what they compare, and `formOpen` keeps a rename or
     *  disconnect in progress from being replaced. */
    var view = "";
    var shown = "";
    var formOpen = false;
    var seq = 0;
    function stateKey(j) {
        if (j.partner) return "p " + j.partner.since + " " + j.partner.name;
        // As a time: the create answer and the database write it differently.
        return j.invite ? "i " + Date.parse(j.invite.expiresAt) : "";
    }

    function showLoading() {
        view = "loading";
        mount.setAttribute("aria-busy", "true");
        add(
            clear(mount),
            el("p", { class: "pt-loading" }, [
                el("span", { class: "nm-pulse-dot", "aria-hidden": "true" }),
                S.loading,
            ]),
        );
    }

    /** Asks the server where things stand and shows it. With `accepting`, a
     *  partner found there means the stored invite is used up. */
    function load(focus, accepting) {
        var n = ++seq;
        // A failed csrf read is asked for again by the next load.
        if (!csrf && !csrfPending) loadCsrf().catch(function () {});
        return request(API, {}).then(
            function (j) {
                if (n !== seq) return;
                if (accepting && j.partner) keepToken(null);
                return route(j, focus);
            },
            function (e) {
                if (n !== seq) return;
                if (e.code === "unauthenticated") showSignedOut(focus);
                else showLoadError(e, focus);
            },
        );
    }
    function route(j, focus) {
        if (j.partner)
            return invite.token
                ? pairedWithInvite(j.partner, focus)
                : showPaired(j.partner, focus);
        if (invite.token) return preview(focus);
        if (j.invite) return showInvite(null, j.invite.expiresAt, focus);
        showCreate(focus);
    }

    function showSignedOut(focus) {
        view = "signedout";
        csrf = "";
        signOutForms(false);
        setStatus("");
        var invited = !!invite.token;
        var t = S.signedOut;
        show(
            card([
                heading(invited ? t.inviteTitle : t.title),
                el("p", { text: invited ? t.inviteBody : t.body }),
                invited && !invite.stored && el("p", { text: t.openAgain }),
                acts(
                    el(
                        "a",
                        { class: "nm-btn nm-btn-acc", href: CFG.loginHref },
                        [t.button, icon("fa-solid fa-arrow-right")],
                    ),
                ),
            ]),
            focus,
        );
    }

    function showLoadError(e, focus) {
        view = "error";
        show(
            card(
                [
                    heading(S.errors.loadTitle),
                    el("p", { text: errorText(e) }),
                    acts(
                        button("nm-btn-ink", S.errors.retry, function () {
                            showLoading();
                            load(true);
                        }),
                    ),
                ],
                "pt-card-warn",
            ),
            focus,
        );
    }

    function showInviteError(title, body, focus) {
        view = "error";
        keepToken(null);
        show(
            card(
                [
                    heading(title),
                    el("p", { text: body }),
                    acts(
                        button("nm-btn-ink", S.errors.continue, function () {
                            showLoading();
                            load(true);
                        }),
                    ),
                ],
                "pt-card-warn",
            ),
            focus,
        );
    }
    /** An answer about the invite itself; false for anything else. */
    function inviteRefused(e, focus) {
        if (e.code === "invalid_invite")
            showInviteError(S.errors.invalidTitle, S.errors.invalidBody, focus);
        else if (e.code === "own_invite")
            showInviteError(S.errors.ownTitle, S.errors.ownBody, focus);
        else return false;
        return true;
    }

    function showCreate(focus) {
        view = "create";
        show(
            [
                card([
                    heading(S.create.title),
                    el("p", { text: S.create.body }),
                    nameForm({
                        label: S.create.nameLabel,
                        hint: S.create.nameHint,
                        autocomplete: "given-name",
                        button: S.create.button,
                        busy: S.create.busy,
                        submit: function (name) {
                            return post("/invite", { name: name }).then(
                                function (j) {
                                    showInvite(j.token, j.expiresAt, true);
                                },
                            );
                        },
                        onError: pairedMeanwhile,
                    }),
                ]),
                shareCard(),
            ],
            focus,
        );
    }
    /** "already_paired": the other person accepted while this was open. */
    function pairedMeanwhile(e) {
        if (e.code !== "already_paired") return false;
        load(true);
        return true;
    }

    /** With a `token` the link is on screen, this once; without one (after a
     *  reload) only its expiry is known. */
    function showInvite(token, expiresAt, focus) {
        view = "invite";
        formOpen = false;
        shown = stateKey({ invite: { expiresAt: expiresAt } });
        var t = S.invite;
        var err = errorLine("pt-invite-err");
        var kids = [
            heading(token ? t.readyTitle : t.waitingTitle),
            el("p", { text: token ? t.readyBody : t.waitingBody }),
        ];
        var main = [];
        if (token) {
            var url = location.origin + location.pathname + "#invite=" + token;
            var input = el("input", {
                id: "pt-link",
                type: "text",
                readonly: true,
                value: url,
                on: {
                    focus: function () {
                        input.select();
                    },
                },
            });
            kids.push(
                el("div", { class: "pt-field pt-field-wide" }, [
                    el("label", { for: "pt-link" }, t.linkLabel),
                    input,
                ]),
            );
            var copy = button(
                "nm-btn-acc",
                [icon("fa-regular fa-copy"), t.copy],
                function () {
                    err.textContent = "";
                    copyText(url).then(
                        function () {
                            add(clear(copy), [
                                icon("fa-solid fa-check"),
                                t.copied,
                            ]);
                            say(t.copied);
                        },
                        function () {
                            err.textContent = t.copyFailed;
                            input.focus();
                            input.select();
                        },
                    );
                },
            );
            main.push(copy);
            if (navigator.share)
                main.push(
                    button(
                        "pt-btn-line",
                        [icon("fa-solid fa-arrow-up-from-bracket"), t.share],
                        function () {
                            // Closing the share sheet rejects too: nothing
                            // to say about either.
                            navigator
                                .share({ text: t.shareText, url: url })
                                .catch(function () {});
                        },
                    ),
                );
        } else
            main.push(
                button("nm-btn-acc", t.newLink, function () {
                    showCreate(true);
                }),
            );
        var cancel = button("pt-btn-line", t.cancel, function () {
            run(cancel, t.cancel, err, function () {
                return post("/invite/cancel", {}).then(function () {
                    return load(true).then(function () {
                        if (view === "create") setStatus(t.cancelled);
                    });
                });
            });
        });
        main.push(cancel);
        kids.push(
            el("p", { class: "pt-small" }, [
                rich(t.expires, { date: fmtExpiry(expiresAt) }),
                token ? "" : " " + t.newLinkHint,
            ]),
            acts(main),
            err,
        );
        show(card(kids), focus);
    }
    function copyText(text) {
        if (!navigator.clipboard) return Promise.reject(new Error("none"));
        return navigator.clipboard.writeText(text);
    }

    /** Changes nothing, so an old csrf just gets a new one and a second try. */
    function previewInvite() {
        var body = { token: invite.token };
        return ask("/preview", body).catch(function (e) {
            if (e.code !== "forbidden") throw e;
            return loadCsrf().then(function () {
                return ask("/preview", body);
            });
        });
    }
    function preview(focus) {
        var n = seq;
        return previewInvite().then(
            function (j) {
                if (n === seq) showAccept(j, focus);
            },
            function (e) {
                if (n !== seq) return;
                if (e.code === "unauthenticated") showSignedOut(focus);
                else if (inviteRefused(e, focus) || pairedMeanwhile(e)) return;
                else showLoadError(e, focus);
            },
        );
    }

    function showAccept(j, focus) {
        view = "accept";
        var t = S.accept;
        var name = { name: j.inviterName };
        show(
            card([
                heading(rich(t.title, name)),
                el("p", { text: t.body }),
                shareGrid(),
                nameForm({
                    label: t.nameLabel,
                    hint: rich(t.nameHint, name),
                    autocomplete: "given-name",
                    button: t.button,
                    busy: t.busy,
                    extra: button("pt-btn-line", t.notNow, function () {
                        if (working) return;
                        keepToken(null);
                        showLoading();
                        load(true);
                    }),
                    submit: function (own) {
                        return post("/accept", {
                            token: invite.token,
                            name: own,
                        }).then(function () {
                            keepToken(null);
                            return load(true);
                        });
                    },
                    onError: function (e) {
                        // Either may be about this very accept, whose answer
                        // got lost: look before saying anything.
                        if (
                            e.code === "already_paired" ||
                            e.code === "invalid_invite"
                        ) {
                            load(true, true);
                            return true;
                        }
                        return inviteRefused(e, true);
                    },
                }),
                el(
                    "p",
                    { class: "pt-small" },
                    rich(t.expires, { date: fmtExpiry(j.expiresAt) }),
                ),
            ]),
            focus,
        );
    }

    /** An invite link opened while paired. Often it is the one this pair was
     *  made with, opened again to get back here: the server knows, and only a
     *  link that still works gets the notice about having one partner. */
    function pairedWithInvite(partner, focus) {
        var n = seq;
        return previewInvite().then(
            function () {
                if (n === seq) showPaired(partner, focus);
            },
            function (e) {
                if (n !== seq) return;
                if (e.code === "unauthenticated") return showSignedOut(focus);
                if (e.code === "invalid_invite" || e.code === "own_invite")
                    keepToken(null);
                showPaired(partner, focus, e.code === "already_paired");
            },
        );
    }

    function showPaired(partner, focus, withInvite) {
        view = "paired";
        shown = stateKey({ partner: partner });
        formOpen = false;
        var name = { name: partner.name };
        var nodes = [];
        if (partner.isNew) {
            nodes.push(
                card(
                    [
                        heading(rich(S.paired.newTitle, name)),
                        el("p", { text: S.paired.newBody }),
                    ],
                    "pt-card-new",
                ),
            );
            // Opening this page is what "seen" means. Best effort: if it
            // fails, the notice just shows again next time.
            ask("/seen", {}).catch(function () {});
        }
        if (withInvite) nodes.push(otherInvite(name));
        nodes.push(
            pairCard(partner),
            card([
                el("h2", { text: S.paired.trySaying }),
                el(
                    "ul",
                    { class: "pt-say" },
                    S.paired.examples.map(function (x) {
                        return el("li", { text: x });
                    }),
                ),
                acts(
                    el(
                        "a",
                        {
                            class: "nm-btn pt-btn-line",
                            href: CFG.dashboardHref,
                        },
                        [S.paired.dashboard, icon("fa-solid fa-arrow-right")],
                    ),
                ),
            ]),
            shareCard(),
        );
        show(nodes, focus);
    }
    /** An invite link opened while already paired. The token is kept, so
     *  disconnecting goes on to it. */
    function otherInvite(name) {
        var box = card(
            [
                heading(S.paired.inviteTitle),
                el("p", null, rich(S.paired.inviteBody, name)),
                acts(
                    button("nm-btn-ink", S.paired.inviteDismiss, function () {
                        keepToken(null);
                        box.remove();
                        var h = mount.querySelector("h2");
                        if (h) h.focus();
                    }),
                ),
            ],
            "pt-card-warn",
        );
        return box;
    }

    function pairCard(partner) {
        var title = heading(rich(S.paired.title, { name: partner.name }));
        var slot = el("div", { class: "pt-box" });
        var rename = button("pt-btn-line", S.rename.button, function () {
            setStatus("");
            openRename();
        });
        var leave = button("pt-btn-danger", S.disconnect.button, function () {
            setStatus("");
            openDisconnect();
        });
        function close(back) {
            formOpen = false;
            add(clear(slot), acts([rename, leave]));
            if (back) back.focus();
        }
        function openRename() {
            formOpen = true;
            var form = nameForm({
                label: S.rename.label,
                hint: S.rename.hint,
                value: partner.name,
                button: S.rename.save,
                busy: S.rename.busy,
                extra: button("pt-btn-line", S.rename.cancel, function () {
                    if (!working) close(rename);
                }),
                submit: function (name) {
                    // `since` names the pairing this panel shows.
                    return post("/rename", {
                        name: name,
                        since: partner.since,
                    })
                        .then(function () {
                            return load(false);
                        })
                        .then(function () {
                            if (view !== "paired") return;
                            setStatus(S.rename.saved);
                            var h = document.getElementById("pt-pair");
                            if (h) h.focus();
                        });
                },
                // "No partner": the other side disconnected meanwhile.
                onError: function (e) {
                    if (e.code !== "bad_request") return false;
                    load(true);
                    return true;
                },
            });
            add(clear(slot), form);
            form.nameInput.focus();
            form.nameInput.select();
        }
        function openDisconnect() {
            formOpen = true;
            var err = errorLine("pt-leave-err");
            var h = el(
                "h3",
                { id: "pt-leave", tabindex: "-1" },
                rich(S.disconnect.title, { name: partner.name }),
            );
            var yes = button(
                "pt-btn-danger",
                S.disconnect.confirm,
                function () {
                    run(yes, S.disconnect.busy, err, function () {
                        return post("/disconnect", { since: partner.since })
                            .then(function () {
                                return load(true);
                            })
                            .then(function () {
                                if (view !== "paired")
                                    setStatus(S.disconnect.done);
                            });
                    });
                },
            );
            add(
                clear(slot),
                el(
                    "div",
                    {
                        class: "pt-box",
                        role: "group",
                        "aria-labelledby": "pt-leave",
                    },
                    [
                        h,
                        el("p", { text: S.disconnect.body }),
                        acts([
                            yes,
                            button(
                                "pt-btn-line",
                                S.disconnect.cancel,
                                function () {
                                    if (!working) close(leave);
                                },
                            ),
                        ]),
                        err,
                    ],
                ),
            );
            h.focus();
        }
        title.id = "pt-pair";
        close();
        return card([
            title,
            el(
                "p",
                null,
                rich(S.paired.since, {
                    date: fmt(partner.since, {
                        day: "numeric",
                        month: "long",
                        year: "numeric",
                    }),
                }),
            ),
            slot,
        ]);
    }

    /* ------------------------------------------------------------------ */
    /* boot                                                                 */
    /* ------------------------------------------------------------------ */

    document.querySelectorAll("[data-dash-csrf]").forEach(function (input) {
        if (!input.form) return;
        input.form.addEventListener("submit", function (e) {
            if (!input.value) e.preventDefault();
        });
    });

    // An invite link pasted into this tab only changes the fragment.
    window.addEventListener("hashchange", function () {
        if (!takeFragment()) return;
        setStatus("");
        showLoading();
        load(true);
    });

    // Back on the tab: has the invite been accepted, replaced or run out, has
    // the pairing changed? A panel that is still right stays as it is.
    document.addEventListener("visibilitychange", function () {
        if (document.visibilityState !== "visible") return;
        if (view !== "invite" && view !== "paired") return;
        if (working || formOpen) return;
        var n = ++seq;
        request(API, {}).then(
            function (j) {
                if (n !== seq || working || formOpen) return;
                if (stateKey(j) !== shown) route(j, false);
            },
            function (e) {
                if (n === seq && e.code === "unauthenticated")
                    showSignedOut(false);
            },
        );
    });

    // Back or Forward can bring the page back as it was left, after a sign-out
    // or for someone else at the same computer: what it showed goes at once.
    window.addEventListener("pageshow", function (e) {
        if (!e.persisted) return;
        csrf = "";
        csrfPending = null;
        working = false;
        signOutForms(false);
        setStatus("");
        showLoading();
        load(false);
    });

    showLoading();
    load(false);
})();
