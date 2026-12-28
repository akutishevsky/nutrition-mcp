// The one HTML escaper for server-rendered pages (the OAuth login page, the
// Apple Health sync pages, the dashboard's sign-in and sign-out pages). It
// used to be copied into each of those three files, and the copies differed:
// the health-sync one also escaped `'`, the other two did not. The stricter
// form is the default here, so the result is safe in text content and in
// double- or single-quoted attribute values alike.
//
// `apostrophe: false` reproduces the older four-character form byte for byte.
// The OAuth login page and the static pages (esc() in scripts/site-partials.ts)
// ask for it: every attribute they render is double-quoted, so a literal `'`
// there is safe, and tests pin the login page's exact bytes (English copy
// alone has "couldn't", "you'll" and the like).
export function escapeHtml(
    str: string,
    opts: { apostrophe?: boolean } = {},
): string {
    const out = str
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    return opts.apostrophe === false ? out : out.replace(/'/g, "&#39;");
}
