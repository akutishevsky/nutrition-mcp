// Only the local single-day summary can offer a plan. The server checks every
// date, bound and revision again at confirmation. No storage in the iframe.
const REBALANCE_META_KEY = "nutrition-mcp.com/calorie-rebalance";
const validRevision = (s) =>
    typeof s === "string" &&
    /^([a-f0-9]{8})-([a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(s);
const validFingerprint = (s) =>
    typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
function validRebalance(p, date, intake, goal, credit) {
    const integer = (n) => Number.isSafeInteger(n) && n >= 0;
    const iso = (s) =>
        typeof s === "string" &&
        /^\d{4}-\d\d-\d\d$/.test(s) &&
        isoDate(s)?.toISOString().slice(0, 10) === s;
    if (
        !p ||
        p.v !== 1 ||
        p.date !== date ||
        !iso(date) ||
        !iso(p.start) ||
        !iso(p.end) ||
        p.start > date ||
        p.end < date ||
        Number(isoDate(p.end)) - Number(isoDate(p.start)) !== 6 * 86400000
    )
        return false;
    if (!validRevision(p.revision) || !validFingerprint(p.fingerprint))
        return false;
    if (
        !Array.isArray(p.skipped) ||
        p.skipped.length > 6 ||
        !p.skipped.every(
            (d, i) =>
                iso(d) &&
                d >= p.start &&
                d < date &&
                (!i || d > p.skipped[i - 1]),
        )
    )
        return false;
    if (
        !integer(intake) ||
        p.intake !== intake ||
        p.goal !== goal ||
        p.credit !== credit ||
        p.difference !== (goal ? intake - goal - credit : 0) ||
        (!goal &&
            !(p.saved > 0 && p.reason === "changed" && p.available === 0)) ||
        ((!p.saved || p.available) && p.difference < MIN_EXCESS)
    )
        return false;
    if (
        !integer(p.total) ||
        !integer(p.available) ||
        !integer(p.saved) ||
        typeof p.stale !== "boolean" ||
        !Array.isArray(p.rows) ||
        p.rows.length > 6
    )
        return false;
    if (
        ![null, "incomplete", "end", "floor", "covered", "changed"].includes(
            p.reason,
        )
    )
        return false;
    const l = p.limits;
    if (
        !integer(l?.cap_kcal) ||
        !l.cap_kcal ||
        l.cap_kcal > MAX_REDUCTION ||
        !integer(l.floor_kcal) ||
        !l.floor_kcal
    )
        return false;
    let previous = date,
        saved = 0,
        room = 0;
    for (const r of p.rows) {
        if (
            !r ||
            !iso(r.date) ||
            r.date <= previous ||
            r.date > p.end ||
            !integer(r.base) ||
            !integer(r.saved) ||
            (r.saved > r.cap && p.reason !== "changed") ||
            !integer(r.cap) ||
            r.cap !== dayCapacity(r.base, l)
        )
            return false;
        previous = r.date;
        saved += r.saved;
        room += r.cap;
    }
    return (
        saved === p.saved &&
        p.available === Math.min(p.total, room) &&
        !p.available === !!p.reason
    );
}

function mountRebalance(root, api, p, date, intake, goal, credit) {
    if (!validRebalance(p, date, intake, goal, credit)) return;
    const S = T.rebalance;
    const block = document.createElement("section");
    block.className = "rb";
    root.appendChild(block);
    const hero = root.querySelector(".gcard");
    const fmt = (n) => nvFmt("kcal", n);
    const txt = (s, vars = {}) => esc(tpl(s, vars));
    const button = (key, primary = false) =>
        `<button type="button" data-rb="${key}" class="btn${primary ? " btn-primary" : ""}">${esc(S[key])}</button>`;
    const actions = (...items) =>
        `<div class="actions">${items.join("")}</div>`;
    const heading = (s) => `<h2 tabindex="-1">${esc(s)}</h2>`;
    const cellDate = (d) => dfmt(d, { weekday: "short", day: "numeric" });
    let selected,
        values,
        busy = false;
    const reflow = (html, editing = false, focus = true) => {
        hero.hidden = editing;
        block.classList.toggle("editing", editing);
        block.innerHTML = html;
        if (focus) block.querySelector("h2").focus();
    };
    const table = (
        editing,
    ) => `<table><thead><tr><th>${esc(S.day)}</th><th>${esc(S.original)}</th>${editing && p.saved ? "<th>" + esc(S.saved) + "</th>" : ""}<th>${esc(S.reduction)}</th><th>${esc(S.goal)}</th></tr></thead>
 <tbody>${p.rows
     .map((r, i) => {
         const day = esc(cellDate(r.date)),
             label = esc(fullDayLabel(r.date)),
             cut = values[i];
         if (!editing && !cut) return "";
         const pick = `<label><input type="checkbox" data-pick="${i}" aria-label="${label}" ${selected[i] ? "checked" : ""} ${r.cap ? "" : "disabled"}>${day}</label>`;
         const input = `<input class="input" aria-label="${esc(S.reduction)} · ${label} (kcal)" type="number" inputmode="numeric" min="0" max="${r.cap}" required step="1" value="${cut}" data-cut="${i}" ${selected[i] ? "" : "disabled"}>`;
         return `<tr><td>${editing ? pick : day}</td><td>${fmt(r.base)}</td>${editing && p.saved ? "<td>" + fmt(r.saved) + "</td>" : ""}<td>${editing ? input : "−" + fmt(cut)}</td><td data-new="${i}">${fmt(r.base - cut)}</td></tr>`;
     })
     .join("")}</tbody></table>`;

    function summary(focus) {
        values = p.rows.map((r) => r.saved);
        selected = values.map((n) => n > 0);
        const note = p.reason ? `<p>${esc(S[p.reason])}</p>` : "";
        if (p.saved) {
            reflow(
                heading(p.stale ? S.review : S.confirmed) +
                    (p.stale ? `<p>${esc(S.stale)}</p>` : "") +
                    note +
                    (p.reason === "changed" ? "" : table(false)) +
                    `<p>${esc(S.expires)}</p>` +
                    actions(
                        button("undo"),
                        p.available ? button("edit", true) : "",
                    ),
                false,
                focus,
            );
            return;
        }
        const days = p.rows
            .filter((r) => r.cap)
            .map(
                (r) =>
                    `<span>${esc(dfmt(r.date, { weekday: "short", month: "short", day: "numeric" }))}</span>`,
            )
            .join("");
        reflow(
            heading(p.available ? S.offer : S.kept) +
                (p.available
                    ? `<p>${txt(S.intro, { n: fmt(p.available) })}</p><div class="rb-days">${days}</div>`
                    : note) +
                actions(
                    button("keep"),
                    p.available ? button("preview", true) : "",
                ),
            false,
            focus,
        );
    }
    function redistribute() {
        values = splitRebalance(
            p.available,
            p.rows.map((r, i) => (selected[i] ? r.cap : 0)),
        );
    }
    function editor() {
        const skipped = p.skipped.length
            ? `<p>${txt(S.skipped, { days: p.skipped.map((d) => dfmt(d, { month: "short", day: "numeric" })).join(", ") })}</p>`
            : "";
        reflow(
            heading(S.title) +
                `<p>${txt(S.limits, { cap: fmt(p.limits.cap_kcal), floor: fmt(p.limits.floor_kcal) })}</p>
 ${skipped}
 ${p.saved ? `<p>${esc(S.replace)}</p>` : ""}
 <div class="rb-head"><b data-total></b>${button("split")}</div>${table(true)}
 <p role="status"></p>
 <label><input type="checkbox" data-checked>${txt(S.checked, { range: dateRange(p.start, date, "cross") })}</label>` +
                actions(button("cancel"), button("confirm", true)),
            true,
        );
        validate();
    }
    function validate() {
        let invalidDay = "";
        let valid = true,
            total = 0;
        for (const input of block.querySelectorAll("[data-cut]")) {
            const i = Number(input.dataset.cut),
                r = p.rows[i];
            const cut = selected[i] ? input.valueAsNumber : 0;
            const ok = Number.isInteger(cut) && cut >= 0 && cut <= r.cap;
            valid &&= ok;
            if (!ok && !invalidDay)
                invalidDay = `${cellDate(r.date)} · 0–${fmt(r.cap)} kcal`;
            input.setAttribute("aria-invalid", String(!ok));
            values[i] = ok ? cut : 0;
            total += values[i];
            block.querySelector(`[data-new="${i}"]`).textContent = ok
                ? fmt(r.base - cut)
                : "—";
        }
        valid &&= total > 0 && total <= p.available;
        block.querySelector("[data-total]").textContent =
            `${fmt(total)} / ${fmt(p.available)} kcal`;
        block.querySelector('[role="status"]').textContent = !valid
            ? invalidDay || S.invalid
            : p.total > total
              ? tpl(S.unused, { n: fmt(p.total - total) })
              : S.expires;
        const ready = valid && block.querySelector("[data-checked]").checked;
        block.querySelector('[data-rb="confirm"]').disabled = !ready;
        return ready;
    }
    block.oninput = (ev) => {
        if (busy) return;
        const input = ev.target;
        if (input.hasAttribute("data-pick")) {
            const i = Number(input.dataset.pick);
            if (p.available === 1 && input.checked) {
                selected.fill(false);
                block
                    .querySelectorAll("[data-pick]")
                    .forEach((field) => (field.checked = field === input));
            }
            selected[i] = input.checked;
            redistribute();
            block.querySelectorAll("[data-cut]").forEach((field, j) => {
                field.value = values[j];
                field.disabled = !selected[j];
            });
        }
        validate();
    };
    block.onkeydown = (ev) => {
        if (!busy && hero.hidden && ev.key === "Escape") summary(true);
    };
    block.onclick = async (ev) => {
        const key = ev.target.closest("[data-rb]")?.dataset.rb;
        if (!key || busy) return;
        if (key === "cancel") return summary(true);
        if (key === "preview" || key === "edit") {
            selected = p.rows.map((r) => r.cap > 0);
            if (!p.saved || p.stale || p.saved > p.available) redistribute();
            selected = values.map((n) => n > 0);
            editor();
            return;
        }
        if (key === "split") {
            redistribute();
            block
                .querySelectorAll("[data-cut]")
                .forEach((field, i) => (field.value = values[i]));
            validate();
            return;
        }
        const action = { keep: "dismiss", undo: "undo", confirm: "apply" }[key];
        if (!action) return;
        const args = { date, revision: p.revision, confirmed: true, action };
        if (action === "apply") {
            if (!validate()) return;
            args.fingerprint = p.fingerprint;
            args.entries_complete = true;
            args.reductions = Object.fromEntries(
                p.rows
                    .map((r, i) => [r.date, values[i]])
                    .filter(([, k]) => k > 0),
            );
        }
        busy = true;
        block
            .querySelectorAll("button,input")
            .forEach((el) => (el.disabled = true));
        ev.target.textContent = S.busy;
        try {
            const result = await api.callTool("set_nutrition_goals", {
                rebalance: args,
            });
            const receipt = result?._meta?.[REBALANCE_META_KEY];
            if (
                receipt?.v !== 1 ||
                receipt.action !== action ||
                !validRevision(receipt.revision) ||
                (action === "apply" &&
                    !validFingerprint(receipt.fingerprint)) ||
                receipt.revision === p.revision
            )
                throw new Error();
            if (action === "apply") {
                p = {
                    ...p,
                    revision: receipt.revision,
                    fingerprint: receipt.fingerprint,
                    stale: false,
                    saved: values.reduce((a, b) => a + b, 0),
                    rows: p.rows.map((r, i) => ({ ...r, saved: values[i] })),
                };
                summary(true);
            } else reflow(heading(action === "dismiss" ? S.kept : S.undone));
        } catch {
            reflow(heading(S.failed));
        } finally {
            busy = false;
        }
    };
    summary(false);
}
