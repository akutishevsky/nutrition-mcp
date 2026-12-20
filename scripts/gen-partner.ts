/**
 * Generates public/partner.html and its translated counterparts under
 * public/{locale}/ from the typed data in src/copy/partner.ts: the page where
 * two people pair up as meal-planning partners.
 *
 * A static SHELL like the dashboard: no user data in it. Everything inside
 * #pt-app is built in the browser by public/partner.js from
 * /api/dashboard/partner*. What this file bakes in is the dashboard's header
 * (nav() with `app: "partner"`) and footer, the page title, a <noscript>
 * line, the locale's PartnerDoc as JSON for partner.js
 * (`<script type="application/json" id="partner-strings">`) and the page's
 * CSS (PARTNER_STYLE), built from the site tokens and `.nm-*` primitives.
 *
 * Unlike /dashboard it is served to signed-out visitors too, with no redirect:
 * an invite link is /partner#invite=<token>, and only the browser ever sees
 * the fragment, so partner.js has to run and put the token away before anyone
 * goes to sign in. Never indexed (noindex meta; the route adds X-Robots-Tag),
 * no hreflang set, no sitemap entry, and no analytics of any kind:
 * BASE_HEAD_ASSETS, and `consent: false` on both nav() and footer().
 *
 * Re-run after editing src/copy/partner.ts or public/partner.js:
 *   bun run scripts/gen-partner.ts
 * The generated .html files are the served artifacts; don't hand-edit them.
 * scripts/dashboard-preview.ts serves every state of it with fake data.
 */

import { HTML_LANG, pathFor, urlFor, type SiteLocale } from "../src/routes.js";
import {
    BASE_HEAD_ASSETS,
    EMAIL_OFF_CLOSE,
    EMAIL_OFF_OPEN,
    ICON_LINKS,
    SITE_SCRIPT,
    THEME_COLOR_LIGHT,
    THEME_PREPAINT,
    WRAPPED_SEASON_PREPAINT,
    esc,
    footer,
    generatedBanner,
    localeFontLinks,
    nav,
    translationNotice,
    versionedAssetUrl,
} from "./site-partials.js";
import { APP_FRAME_CSS } from "./gen-dashboard.js";
import { PARTNER, partnerFor } from "../src/copy/partner.js";

/** The page route. */
const SUFFIX = "/partner";

/** The sign-in link: the dashboard's login with the allowlisted return key
 * and, off English, the page's locale. */
export function partnerLoginHref(locale: SiteLocale): string {
    return (
        "/dashboard/login?return=partner" +
        (locale !== "en" ? `&locale=${locale}` : "")
    );
}

export const PARTNER_STYLE = `        <style>
${APP_FRAME_CSS}

    .pt {
        width: 100%;
        max-width: 800px;
        margin: 0 auto;
        padding: clamp(20px, 4vw, 48px) var(--gutter) clamp(40px, 6vw, 80px);
        display: flex;
        flex-direction: column;
        gap: 24px;
        flex: 1 0 auto;
    }
    .pt-title {
        margin: 0 0 14px;
        font-weight: 800;
        font-size: clamp(40px, 6vw, 60px);
        line-height: 1;
        letter-spacing: -0.045em;
        text-wrap: balance;
    }
    .pt-app {
        display: flex;
        flex-direction: column;
        gap: 20px;
        min-width: 0;
    }
    .pt-app:empty,
    .pt-status:empty {
        display: none;
    }
    .pt-status {
        margin: 0;
        padding: 12px 18px;
        border-radius: 18px;
        background: var(--acc-soft);
        color: var(--acc-txt);
        font-size: 15px;
        font-weight: 700;
    }
    .pt-loading {
        margin: 0;
        display: flex;
        align-items: center;
        gap: 10px;
        min-height: 120px;
        color: var(--ink2);
        font-weight: 600;
    }
    .pt-noscript {
        margin: 0;
        padding: 18px 20px;
        border-radius: 22px;
        background: var(--panel);
        border: 1px solid var(--line);
        color: var(--ink2);
    }

    .pt-card {
        padding: clamp(20px, 4vw, 32px);
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 16px;
        min-width: 0;
    }
    .pt-card h2 {
        margin: 0;
        font-weight: 800;
        font-size: clamp(24px, 3.4vw, 30px);
        line-height: 1.12;
        letter-spacing: -0.03em;
        overflow-wrap: anywhere;
    }
    .pt-card h2:focus,
    .pt-card h3:focus {
        outline: none;
    }
    .pt-card h3 {
        margin: 0;
        font-weight: 800;
        font-size: 17px;
        line-height: 1.25;
        letter-spacing: -0.01em;
    }
    .pt-card p {
        margin: 0;
        max-width: 60ch;
        color: var(--ink2);
        overflow-wrap: anywhere;
    }
    .pt-card .pt-small {
        font-size: 14px;
    }
    .pt-card-warn {
        background: color-mix(in srgb, var(--cal) 10%, var(--panel));
        border-color: color-mix(in srgb, var(--cal) 45%, var(--panel));
    }
    .pt-card-new {
        background: var(--acc-soft);
        border-color: color-mix(in srgb, var(--acc) 35%, var(--panel));
    }
    /* On the green card the grey body text needs the ink colour. */
    .pt-card-new p,
    .pt-card-warn p {
        color: var(--ink);
    }

    .pt-form,
    .pt-box {
        width: 100%;
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 16px;
    }
    .pt-field {
        width: 100%;
        max-width: 440px;
        display: flex;
        flex-direction: column;
        gap: 6px;
    }
    .pt-field-wide {
        max-width: none;
    }
    .pt-field label {
        font-size: 15px;
        font-weight: 700;
        color: var(--ink);
    }
    /* 16px, or iOS Safari zooms the page when the field takes focus. */
    .pt-field input {
        width: 100%;
        min-width: 0;
        height: 50px;
        padding: 0 16px;
        border: 1px solid var(--field-line);
        border-radius: 16px;
        background: var(--panel);
        color: var(--ink);
        font: inherit;
        font-size: 16px;
        font-weight: 600;
    }
    .pt-field input[readonly] {
        background: var(--bg2);
        font-family: var(--mono);
        font-size: 16px;
        font-weight: 500;
        text-overflow: ellipsis;
    }
    .pt-field input[aria-invalid="true"] {
        border-color: var(--fat-icon);
    }
    .pt-card .pt-hint {
        font-size: 14px;
    }
    .pt-card .pt-err {
        font-size: 15px;
        font-weight: 700;
        color: var(--fat-icon);
    }
    .pt-err:empty {
        display: none;
    }

    .pt-acts {
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
        max-width: 100%;
    }
    /* Translations run long, so a label may wrap instead of overflowing. */
    .pt .nm-btn {
        height: auto;
        min-height: 48px;
        padding: 10px 22px;
        line-height: 1.2;
        white-space: normal;
        text-align: center;
    }
    .pt .nm-btn-acc {
        box-shadow: none;
    }
    .pt .nm-btn[aria-disabled="true"] {
        opacity: 0.6;
        cursor: progress;
    }
    .pt-btn-line {
        background: transparent;
        border: 1px solid var(--line2);
        color: var(--ink);
    }
    .pt-btn-line:hover {
        border-color: var(--ink3);
        color: var(--ink);
    }
    .pt-btn-danger {
        background: transparent;
        border: 1px solid color-mix(in srgb, var(--fat-icon) 55%, var(--panel));
        color: var(--fat-icon);
    }
    .pt-btn-danger:hover {
        background: color-mix(in srgb, var(--fat-icon) 10%, transparent);
        color: var(--fat-icon);
    }
    @media (max-width: 479px) {
        .pt-acts {
            width: 100%;
        }
        .pt-acts .nm-btn {
            flex: 1 1 auto;
        }
    }

    /* What you share */
    .pt-share {
        width: 100%;
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 210px), 1fr));
        gap: 12px;
    }
    .pt-share > div {
        padding: 16px 18px;
        border-radius: 20px;
        background: var(--bg2);
        display: flex;
        flex-direction: column;
        gap: 10px;
        min-width: 0;
    }
    .pt-share h3 {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 16px;
    }
    .pt-share h3 i {
        color: var(--c-icon, var(--acc-txt));
        font-size: 15px;
    }
    .pt-share ul {
        margin: 0;
        padding: 0;
        list-style: none;
        display: flex;
        flex-direction: column;
        gap: 8px;
    }
    .pt-share li {
        position: relative;
        padding-left: 14px;
        font-size: 14.5px;
        line-height: 1.45;
        color: var(--ink2);
    }
    .pt-share li::before {
        content: "";
        position: absolute;
        left: 0;
        top: 0.6em;
        width: 5px;
        height: 5px;
        border-radius: 50%;
        background: var(--ink3);
    }
    .pt-say {
        width: 100%;
        margin: 0;
        padding: 0;
        list-style: none;
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 8px;
    }
    .pt-say li {
        padding: 10px 16px;
        border-radius: 18px;
        background: var(--bg2);
        color: var(--ink);
        font-size: 15px;
        font-weight: 600;
    }
        </style>`;

/** Everything partner.js needs from the generator, as one JSON blob. */
function clientConfig(locale: SiteLocale): string {
    const json = JSON.stringify({
        locale,
        lang: HTML_LANG[locale],
        loginHref: partnerLoginHref(locale),
        homeHref: pathFor(locale, ""),
        dashboardHref: pathFor(locale, "/dashboard"),
        strings: partnerFor(locale),
    });
    // Inside <script>: no "</script>" or "<!--" may appear, so every "<"
    // goes out as a JSON escape (still the same string once parsed).
    return json.replace(/</g, "\\u003c");
}

export function renderPartner(locale: SiteLocale): string {
    const d = partnerFor(locale);
    const notice = translationNotice(locale, SUFFIX);
    return `<!doctype html>
<html lang="${HTML_LANG[locale]}">
    <head>
        <title>${esc(d.meta.title)}</title>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta charset="utf-8" />
        <meta name="description" content="${esc(d.meta.description).replace(/"/g, "&quot;")}" />
${ICON_LINKS}
        <meta name="theme-color" content="${THEME_COLOR_LIGHT}" />
        <!-- A private page: never indexed, no hreflang set, no sitemap
             entry. -->
        <meta name="robots" content="noindex, nofollow" />
        <link rel="canonical" href="${urlFor(locale, SUFFIX)}" />
${BASE_HEAD_ASSETS}${localeFontLinks(locale)}
${PARTNER_STYLE}
    </head>
    <body class="dash-app">
${generatedBanner("scripts/gen-partner.ts")}
${EMAIL_OFF_OPEN}
${THEME_PREPAINT}
${WRAPPED_SEASON_PREPAINT}

${nav(locale, SUFFIX, undefined, { app: "partner", consent: false, blobs: "compact" })}

        <main id="main" class="pt">
${notice ? `${notice}\n` : ""}            <header>
                <p class="nm-eyebrow">${esc(d.eyebrow)}</p>
                <h1 class="pt-title">${esc(d.title)}</h1>
                <p class="nm-lead">${esc(d.lead)}</p>
            </header>
            <p id="pt-live" class="vh" role="status"></p>
            <p id="pt-status" class="pt-status"></p>
            <div id="pt-app" class="pt-app"></div>
            <noscript><p class="pt-noscript">${esc(d.noScript)}</p></noscript>
        </main>

${footer(locale, undefined, { consent: false })}

        <script type="application/json" id="partner-strings">${clientConfig(locale)}</script>
${SITE_SCRIPT}
        <script src="${versionedAssetUrl("/partner.js")}" defer></script>
${EMAIL_OFF_CLOSE}
    </body>
</html>
`;
}

if (import.meta.main) {
    for (const locale of Object.keys(PARTNER) as SiteLocale[]) {
        const file =
            locale === "en"
                ? "./public/partner.html"
                : `./public/${locale}/partner.html`;
        await Bun.write(file, renderPartner(locale));
        console.log(`wrote ${file} (${pathFor(locale, SUFFIX)})`);
    }
}
