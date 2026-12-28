import { test, expect } from "bun:test";
import { esc } from "../scripts/site-partials.js";

// The generators write esc() output into element text and into double-quoted
// attributes alike, so a quote in the copy must not end an attribute early.
test("esc() output survives a double-quoted attribute", () => {
    const copy = `Say "hi" & it's <b>done</b>`;
    let title: string | null = null;
    new HTMLRewriter()
        .on("p", {
            element(el) {
                expect([...el.attributes].map(([name]) => name)).toEqual([
                    "title",
                ]);
                title = el.getAttribute("title");
            },
        })
        .transform(`<p title="${esc(copy)}"></p>`);
    expect(title).not.toBeNull();
    expect(title!).not.toContain('"');
    expect(esc(copy)).toBe(
        "Say &quot;hi&quot; &amp; it's &lt;b&gt;done&lt;/b&gt;",
    );
});
