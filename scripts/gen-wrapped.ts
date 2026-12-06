/**
 * Generates public/wrapped.html and, for every other locale,
 * public/{locale}/wrapped.html: Nutrition Wrapped, the yearly recap.
 *
 * One static page per locale, indexable like every PAGE_ROUTES page
 * (canonical, hreflang, sitemap entry), and it carries no user data at all.
 * What it bakes in is the signed-out teaser (hero, sample card, "what's
 * inside"), an empty story root, a <noscript> line and the locale's
 * WrappedDoc as JSON for public/wrapped.js
 * (`<script type="application/json" id="wrapped-strings">`). wrapped.js asks
 * GET /api/dashboard/wrapped; a 401 leaves the teaser as it is, a 200 hides
 * it and plays the story full-screen, then draws the share picture on a
 * canvas in the browser.
 *
 * Unlike the other public pages it loads NO analytics (ANALYTICS_FREE_PAGES
 * in src/routes.ts): BASE_HEAD_ASSETS, and `consent: false` on both nav()
 * and footer(). The signed-in view shows the visitor's own stats, and the
 * page cannot tell before paint which view it will be.
 *
 * Page CSS is WRAPPED_STYLE below: the teaser is built from the site tokens
 * and `.nm-*` primitives, so dark mode needs nothing; the story overlay uses
 * one fixed dark palette on purpose (like the share picture), so it looks
 * the same in either theme.
 *
 * Re-run after editing src/copy/wrapped.ts:
 *   bun run scripts/gen-wrapped.ts
 * The generated .html files are the served artifacts — don't hand-edit them.
 * scripts/wrapped-preview.ts serves them with a fake API.
 */

import { HTML_LANG, pathFor, type SiteLocale } from "../src/routes.js";
import {
    BASE_HEAD_ASSETS,
    EMAIL_OFF_CLOSE,
    EMAIL_OFF_OPEN,
    ICON_LINKS,
    OG_IMAGE_META,
    SITE,
    SITE_SCRIPT,
    THEME_COLOR_LIGHT,
    THEME_PREPAINT,
    esc,
    footer,
    generatedBanner,
    localeHead,
    nav,
    translationNotice,
    versionedAssetUrl,
} from "./site-partials.js";
import type { PluralForms } from "../src/copy/chrome.js";
import { WRAPPED, wrappedFor } from "../src/copy/wrapped.js";

/** The page route (PAGE_ROUTES key in src/routes.ts). */
const SUFFIX = "/wrapped";
const FILE = "wrapped.html";

/** The sign-in link: the dashboard's login with the allowlisted return key
 * (RETURN_TARGETS in src/routes.ts) and, off English, the page's locale. */
export function loginHref(locale: SiteLocale): string {
    return (
        "/dashboard/login?return=wrapped" +
        (locale !== "en" ? `&locale=${locale}` : "")
    );
}

const attr = (s: string) => esc(s).replace(/"/g, "&quot;");

export const WRAPPED_STYLE = `        <style>
            main.wr-main {
                position: relative;
                z-index: 1;
                overflow-x: clip;
            }
            .wr-wrap {
                box-sizing: content-box;
                max-width: var(--container);
                margin: 0 auto;
                padding: 0 var(--gutter);
            }

            /* ---- teaser ---- */
            .wr-hero {
                padding-top: clamp(28px, 5vw, 72px);
                padding-bottom: clamp(28px, 4vw, 56px);
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                gap: 40px clamp(32px, 6vw, 88px);
            }
            .wr-hero-text {
                flex: 1 1 440px;
                min-width: 0;
                display: flex;
                flex-direction: column;
                align-items: flex-start;
                gap: 20px;
            }
            .wr-hero .nm-pill {
                animation: nm-rise 0.6s both;
            }
            .wr-pill-dot {
                width: 8px;
                height: 8px;
                border-radius: 50%;
                background: linear-gradient(135deg, var(--cal), var(--fat), var(--pro));
            }
            .wr-hero .nm-h1 {
                max-width: 12ch;
                animation: nm-rise 0.6s 0.08s both;
            }
            .wr-grad {
                background: linear-gradient(100deg, var(--cal), var(--fat) 45%, var(--pro));
                -webkit-background-clip: text;
                background-clip: text;
                color: transparent;
            }
            .wr-hero .nm-lead {
                animation: nm-rise 0.6s 0.16s both;
            }
            .wr-cta {
                display: flex;
                flex-direction: column;
                align-items: flex-start;
                gap: 12px;
                width: 100%;
                animation: nm-rise 0.6s 0.22s both;
            }
            .wr-small {
                margin: 0;
                max-width: 46ch;
                font-size: 14px;
                line-height: 1.5;
                color: var(--ink3);
            }
            .wr-status {
                margin: 0;
                display: flex;
                align-items: center;
                gap: 10px;
                font-size: 15px;
                font-weight: 600;
                color: var(--ink2);
            }
            .wr-status[hidden] {
                display: none;
            }

            /* In-app browser hint */
            .wr-inapp {
                display: flex;
                gap: 14px;
                align-items: flex-start;
                width: 100%;
                box-sizing: border-box;
                padding: 14px 16px;
                border-radius: 20px;
                background: color-mix(in srgb, var(--cal) 14%, var(--panel));
                border: 1px solid color-mix(in srgb, var(--cal) 45%, var(--panel));
                color: var(--ink);
                font-size: 15px;
                line-height: 1.5;
            }
            .wr-inapp[hidden] {
                display: none;
            }
            .wr-inapp i {
                margin-top: 3px;
                color: var(--cal-icon);
            }
            .wr-inapp p {
                margin: 0;
            }
            .wr-inapp strong {
                display: block;
                font-weight: 800;
            }

            /* The sample card: a little 9:16 story frame */
            .wr-sample {
                flex: 0 1 340px;
                min-width: 0;
                max-width: min(340px, calc(100% - 24px));
                margin: 0 auto;
                animation: nm-rise 0.7s 0.2s both;
            }
            .wr-sample-card {
                position: relative;
                overflow: hidden;
                aspect-ratio: 9 / 16;
                max-height: 620px;
                margin: 0 auto;
                box-sizing: border-box;
                padding: 26px 22px 22px;
                border-radius: 32px;
                color: #fff;
                background:
                    radial-gradient(circle at 18% 12%, color-mix(in srgb, var(--cal) 90%, transparent), transparent 55%),
                    radial-gradient(circle at 92% 46%, color-mix(in srgb, var(--fat) 85%, transparent), transparent 50%),
                    radial-gradient(circle at 10% 82%, color-mix(in srgb, var(--pro) 90%, transparent), transparent 55%),
                    radial-gradient(circle at 90% 100%, color-mix(in srgb, var(--wat) 80%, transparent), transparent 50%),
                    #1a1030;
                box-shadow: var(--shadow-pop);
                display: flex;
                flex-direction: column;
                gap: 14px;
                transform: rotate(2deg);
            }
            .wr-sample-tag {
                position: absolute;
                top: 18px;
                right: 18px;
                padding: 4px 10px;
                border-radius: 999px;
                background: rgba(11, 13, 18, 0.35);
                font-family: var(--mono);
                font-size: 11px;
                letter-spacing: 0.08em;
                text-transform: uppercase;
            }
            .wr-sample-brand {
                display: flex;
                align-items: center;
                gap: 8px;
                font-weight: 800;
                font-size: 14px;
            }
            .wr-sample-brand .nm-logo {
                color: #fff;
            }
            .wr-sample-title {
                margin: 6px 0 0;
                font-size: 22px;
                font-weight: 800;
                line-height: 1.05;
                letter-spacing: -0.02em;
            }
            .wr-sample-year {
                margin: 0;
                font-size: clamp(64px, 20vw, 92px);
                font-weight: 800;
                line-height: 0.85;
                letter-spacing: -0.06em;
            }
            .wr-sample-grid {
                display: grid;
                grid-template-columns: 1fr 1fr;
                gap: 10px;
                margin-top: auto;
            }
            .wr-sample-tile {
                padding: 12px;
                border-radius: 18px;
                background: rgba(11, 13, 18, 0.3);
                display: flex;
                flex-direction: column;
                gap: 2px;
                min-width: 0;
            }
            .wr-sample-tile b {
                font-size: 28px;
                font-weight: 800;
                letter-spacing: -0.03em;
                line-height: 1;
            }
            .wr-sample-tile span {
                font-size: 12.5px;
                font-weight: 600;
                opacity: 0.85;
            }
            .wr-sample-wide {
                grid-column: 1 / -1;
            }
            .wr-sample-wide b {
                font-size: 18px;
                line-height: 1.2;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            /* What's inside */
            .wr-features {
                padding: clamp(22px, 4vw, 40px);
                margin-bottom: var(--section-pad);
                display: grid;
                gap: 18px;
            }
            .wr-features h2 {
                margin: 0;
                font-size: clamp(24px, 2.8vw, 32px);
                font-weight: 800;
                letter-spacing: -0.03em;
            }
            .wr-features ul {
                margin: 0;
                padding: 0;
                list-style: none;
                display: grid;
                grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr));
                gap: 10px;
            }
            .wr-features li {
                display: flex;
                gap: 12px;
                align-items: flex-start;
                padding: 14px 16px;
                border-radius: 18px;
                background: var(--bg2);
                font-size: 15.5px;
                line-height: 1.5;
                color: var(--ink2);
            }
            .wr-features li .nm-dot {
                margin-top: 8px;
            }

            /* Panels wrapped.js puts in #wr-app (error, not enough, done) */
            .wr-app:empty {
                display: none;
            }
            .wr-app {
                padding-top: clamp(28px, 5vw, 72px);
                padding-bottom: var(--section-pad);
            }
            .wr-panel {
                position: relative;
                overflow: hidden;
                max-width: 640px;
                margin: 0 auto;
                padding: clamp(26px, 5vw, 44px);
                display: flex;
                flex-direction: column;
                align-items: flex-start;
                gap: 16px;
            }
            .wr-panel h1,
            .wr-panel h2 {
                margin: 0;
                font-size: clamp(28px, 4vw, 40px);
                font-weight: 800;
                line-height: 1.05;
                letter-spacing: -0.035em;
            }
            .wr-panel p {
                margin: 0;
                font-size: 17px;
                line-height: 1.55;
                color: var(--ink2);
            }
            .wr-panel .nm-blob {
                opacity: 0.18;
            }
            .wr-panel > :not(.nm-blob) {
                position: relative;
            }
            .wr-panel-actions {
                display: flex;
                flex-wrap: wrap;
                gap: 10px;
            }
            .wr-meter {
                width: 100%;
                height: 10px;
                border-radius: 999px;
                background: var(--track);
                overflow: hidden;
            }
            .wr-meter span {
                display: block;
                height: 100%;
                border-radius: inherit;
                background: linear-gradient(90deg, var(--cal), var(--fat), var(--pro));
            }

            /* ---- the story: one full-screen, snap-scrolling overlay ---- */
            html.wr-lock,
            html.wr-lock body {
                overflow: hidden;
            }
            .wr-story {
                --w-bg: #0b0d12;
                --w-ink: #ffffff;
                --w-ink2: rgba(255, 255, 255, 0.78);
                --w-glass: rgba(255, 255, 255, 0.1);
                --w-line: rgba(255, 255, 255, 0.16);
                --w-cal: #ff9f0a;
                --w-pro: #8b5cf6;
                --w-car: #10b981;
                --w-fat: #f43f7e;
                --w-wat: #0ea5e9;
                --w-fib: #14b8a6;
                --w-sug: #84cc16;
                --w-caf: #d4a56a;
                position: fixed;
                inset: 0;
                z-index: 1000;
                overflow-x: hidden;
                overflow-y: auto;
                scroll-snap-type: y mandatory;
                overscroll-behavior: contain;
                scrollbar-width: none;
                background: var(--w-bg);
                color: var(--w-ink);
                font-family: var(--font);
                -webkit-tap-highlight-color: transparent;
            }
            .wr-story:focus {
                outline: none;
            }
            .wr-story::-webkit-scrollbar {
                display: none;
            }
            .wr-story[hidden] {
                display: none;
            }
            .wr-bar {
                position: fixed;
                z-index: 3;
                top: 0;
                left: 0;
                right: 0;
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 12px;
                padding: calc(env(safe-area-inset-top) + 14px)
                    calc(env(safe-area-inset-right) + 16px) 14px
                    calc(env(safe-area-inset-left) + 18px);
                pointer-events: none;
            }
            .wr-bar > * {
                pointer-events: auto;
            }
            .wr-brand {
                display: inline-flex;
                align-items: center;
                gap: 8px;
                font-weight: 800;
                font-size: 15px;
                letter-spacing: -0.01em;
            }
            .wr-brand .nm-logo {
                color: var(--w-ink);
            }
            .wr-iconbtn {
                width: 44px;
                height: 44px;
                display: grid;
                place-items: center;
                padding: 0;
                border: 1px solid var(--w-line);
                border-radius: 50%;
                background: rgba(11, 13, 18, 0.35);
                -webkit-backdrop-filter: blur(14px);
                backdrop-filter: blur(14px);
                color: var(--w-ink);
                cursor: pointer;
                font-size: 18px;
            }
            .wr-iconbtn:hover {
                background: rgba(255, 255, 255, 0.16);
            }
            .wr-dots {
                position: fixed;
                z-index: 3;
                right: calc(env(safe-area-inset-right) + 8px);
                top: 50%;
                transform: translateY(-50%);
                display: flex;
                flex-direction: column;
                gap: 2px;
            }
            .wr-dot {
                width: 22px;
                height: 18px;
                padding: 0;
                border: 0;
                background: transparent;
                display: grid;
                place-items: center;
                cursor: pointer;
            }
            .wr-dot::before {
                content: "";
                width: 6px;
                height: 6px;
                border-radius: 999px;
                background: rgba(255, 255, 255, 0.4);
                transition:
                    height 0.3s var(--ease-out),
                    background 0.3s;
            }
            .wr-dot[aria-current="true"]::before {
                height: 16px;
                background: var(--w-ink);
            }
            .wr-next {
                position: absolute;
                left: 50%;
                bottom: calc(env(safe-area-inset-bottom) + 18px);
                transform: translateX(-50%);
                animation: wr-bob 2.2s ease-in-out infinite;
            }
            @keyframes wr-bob {
                50% {
                    transform: translate(-50%, 6px);
                }
            }

            /* One screen per viewport. A screen taller than the viewport
               (a small phone, a long translation) scrolls on its own, and
               "safe center" falls back to the top instead of clipping. */
            .wr-screen {
                --a: var(--w-cal);
                --b: var(--w-pro);
                position: relative;
                overflow-x: hidden;
                overflow-y: auto;
                overscroll-behavior-y: auto;
                scrollbar-width: none;
                box-sizing: border-box;
                min-height: 100vh;
                min-height: 100dvh;
                height: 100vh;
                height: 100dvh;
                scroll-snap-align: start;
                scroll-snap-stop: always;
                display: flex;
                flex-direction: column;
                justify-content: center;
                justify-content: safe center;
                padding: calc(env(safe-area-inset-top) + 76px)
                    calc(env(safe-area-inset-right) + 36px)
                    calc(env(safe-area-inset-bottom) + 84px)
                    calc(env(safe-area-inset-left) + 24px);
                background:
                    radial-gradient(120% 70% at 0% 0%, color-mix(in srgb, var(--a) 62%, transparent), transparent 62%),
                    radial-gradient(110% 70% at 100% 100%, color-mix(in srgb, var(--b) 60%, transparent), transparent 62%),
                    var(--w-bg);
            }
            .wr-screen[data-tone="days"] {
                --a: var(--w-car);
                --b: var(--w-wat);
            }
            .wr-screen[data-tone="meals"] {
                --a: var(--w-fat);
                --b: var(--w-cal);
            }
            .wr-screen[data-tone="totals"] {
                --a: var(--w-cal);
                --b: var(--w-fat);
            }
            .wr-screen[data-tone="foods"] {
                --a: var(--w-pro);
                --b: var(--w-fat);
            }
            .wr-screen[data-tone="habits"] {
                --a: var(--w-wat);
                --b: var(--w-pro);
            }
            .wr-screen[data-tone="goals"] {
                --a: var(--w-sug);
                --b: var(--w-car);
            }
            .wr-screen[data-tone="weight"] {
                --a: var(--w-fib);
                --b: var(--w-wat);
            }
            .wr-screen[data-tone="share"] {
                --a: var(--w-pro);
                --b: var(--w-cal);
                justify-content: flex-start;
                padding-bottom: calc(env(safe-area-inset-bottom) + 24px);
            }
            /* The orb is clipped by its own box, so it never adds to a
               screen's scrollable height. */
            .wr-screen::-webkit-scrollbar {
                display: none;
            }
            .wr-orb {
                position: absolute;
                inset: 0;
                overflow: hidden;
                pointer-events: none;
            }
            .wr-orb::before {
                content: "";
                position: absolute;
                width: 70vmax;
                height: 70vmax;
                right: -30vmax;
                top: 18%;
                border-radius: 50%;
                background: radial-gradient(circle, color-mix(in srgb, var(--b) 45%, transparent), transparent 65%);
                filter: blur(10px);
                opacity: 0.8;
            }
            .wr-screen.is-in .wr-orb::before {
                animation: wr-drift 14s ease-in-out infinite alternate;
            }
            @keyframes wr-drift {
                to {
                    transform: translate(-12vmax, 10vmax) scale(1.15);
                }
            }
            .wr-inner {
                position: relative;
                z-index: 1;
                width: 100%;
                max-width: 560px;
                margin: 0 auto;
                display: flex;
                flex-direction: column;
                gap: 14px;
                min-height: 0;
            }
            .wr-eyebrow {
                margin: 0;
                font-family: var(--mono);
                font-size: 13px;
                font-weight: 500;
                letter-spacing: 0.14em;
                text-transform: uppercase;
                color: var(--w-ink2);
            }
            .wr-big {
                margin: 0;
                font-weight: 800;
                font-size: clamp(96px, 31vw, 200px);
                line-height: 0.86;
                letter-spacing: -0.065em;
                font-variant-numeric: tabular-nums;
                overflow-wrap: anywhere;
            }
            .wr-big {
                background: linear-gradient(
                    180deg,
                    var(--w-ink) 45%,
                    color-mix(in srgb, var(--a) 45%, var(--w-ink))
                );
                -webkit-background-clip: text;
                background-clip: text;
                color: transparent;
            }
            .wr-big.wr-year {
                font-size: clamp(110px, 36vw, 240px);
                background: linear-gradient(
                    120deg,
                    var(--w-cal),
                    var(--w-fat) 50%,
                    var(--w-pro)
                );
                -webkit-background-clip: text;
                background-clip: text;
            }
            .wr-big.wr-big-md {
                font-size: clamp(76px, 23vw, 150px);
            }
            .wr-big.wr-big-sm {
                font-size: clamp(56px, 16vw, 110px);
            }
            .wr-big .wr-unit {
                margin-left: 0.12em;
                font-size: 0.32em;
                letter-spacing: -0.02em;
            }
            .wr-title {
                margin: 0;
                font-weight: 800;
                font-size: clamp(40px, 11vw, 72px);
                line-height: 0.98;
                letter-spacing: -0.045em;
                text-wrap: balance;
            }
            .wr-label {
                margin: 0;
                font-weight: 800;
                font-size: clamp(24px, 6.4vw, 34px);
                line-height: 1.1;
                letter-spacing: -0.025em;
            }
            .wr-sub {
                margin: 0;
                font-size: 17px;
                line-height: 1.5;
                color: var(--w-ink2);
                text-wrap: pretty;
            }
            .wr-chip {
                align-self: flex-start;
                display: inline-flex;
                align-items: center;
                gap: 10px;
                max-width: 100%;
                box-sizing: border-box;
                padding: 10px 16px;
                border-radius: 999px;
                background: var(--w-glass);
                border: 1px solid var(--w-line);
                font-size: 16px;
                font-weight: 700;
                line-height: 1.3;
            }
            .wr-chip i {
                color: var(--a);
            }
            .wr-quote {
                margin: 4px 0 0;
                padding: 16px 18px;
                border-radius: 22px;
                background: var(--w-glass);
                border: 1px solid var(--w-line);
                font-size: 17px;
                line-height: 1.5;
                overflow-wrap: anywhere;
            }
            .wr-quote b {
                font-weight: 800;
            }
            .wr-hint {
                display: inline-flex;
                align-items: center;
                gap: 8px;
                margin-top: 18px;
                font-family: var(--mono);
                font-size: 12px;
                letter-spacing: 0.12em;
                text-transform: uppercase;
                color: var(--w-ink2);
            }
            .wr-tiles {
                display: grid;
                grid-template-columns: repeat(2, minmax(0, 1fr));
                gap: 10px;
                margin-top: 6px;
            }
            .wr-tile {
                padding: 14px;
                border-radius: 20px;
                background: var(--w-glass);
                border: 1px solid var(--w-line);
                display: flex;
                flex-direction: column;
                gap: 4px;
                min-width: 0;
            }
            .wr-tile b {
                font-size: clamp(24px, 7vw, 32px);
                font-weight: 800;
                letter-spacing: -0.03em;
                line-height: 1.05;
                color: var(--t, var(--w-ink));
                overflow-wrap: anywhere;
            }
            .wr-tile b small {
                margin-left: 3px;
                font-size: 0.55em;
                font-weight: 700;
                color: var(--w-ink);
            }
            .wr-tile span {
                font-size: 14px;
                font-weight: 600;
                color: var(--w-ink2);
            }
            .wr-tile-lg b {
                font-size: clamp(34px, 11vw, 56px);
            }
            .wr-list {
                margin: 6px 0 0;
                padding: 0;
                list-style: none;
                display: flex;
                flex-direction: column;
                gap: 8px;
            }
            .wr-list li {
                display: flex;
                align-items: center;
                gap: 14px;
                padding: 12px 14px;
                border-radius: 20px;
                background: var(--w-glass);
                border: 1px solid var(--w-line);
                min-width: 0;
            }
            .wr-list li:first-child {
                padding: 16px;
                background: color-mix(in srgb, var(--a) 30%, rgba(255, 255, 255, 0.08));
            }
            .wr-rank {
                flex: none;
                width: 34px;
                font-size: 28px;
                font-weight: 800;
                letter-spacing: -0.04em;
                color: var(--a);
                text-align: center;
            }
            .wr-list li:first-child .wr-rank {
                color: var(--w-ink);
            }
            .wr-food {
                flex: 1;
                min-width: 0;
                font-size: 18px;
                font-weight: 700;
                line-height: 1.25;
                overflow: hidden;
                display: -webkit-box;
                -webkit-line-clamp: 2;
                -webkit-box-orient: vertical;
                overflow-wrap: anywhere;
            }
            .wr-list li:first-child .wr-food {
                font-size: 21px;
            }
            .wr-count {
                flex: none;
                font-family: var(--mono);
                font-size: 13px;
                color: var(--w-ink2);
                white-space: nowrap;
            }
            .wr-bars {
                display: flex;
                align-items: flex-end;
                gap: 6px;
                height: 130px;
                margin-top: 8px;
                padding: 14px 14px 0;
                border-radius: 22px 22px 0 0;
            }
            .wr-bar-col {
                flex: 1;
                min-width: 0;
                height: 100%;
                display: flex;
                flex-direction: column;
                justify-content: flex-end;
                align-items: center;
                gap: 6px;
            }
            .wr-bar-fill {
                width: 100%;
                max-width: 28px;
                min-height: 4px;
                border-radius: 8px 8px 3px 3px;
                background: rgba(255, 255, 255, 0.28);
                transform-origin: bottom;
            }
            .wr-bar-col[data-best] .wr-bar-fill {
                background: linear-gradient(180deg, var(--w-ink), var(--a));
            }
            .wr-bar-m {
                font-family: var(--mono);
                font-size: 11px;
                color: var(--w-ink2);
            }
            .wr-bar-col[data-best] .wr-bar-m {
                color: var(--w-ink);
                font-weight: 700;
            }
            .wr-chart-label {
                margin: 10px 0 0;
                font-family: var(--mono);
                font-size: 12px;
                letter-spacing: 0.1em;
                text-transform: uppercase;
                color: var(--w-ink2);
            }

            /* Share screen */
            .wr-share {
                height: 100%;
                justify-content: flex-start;
                gap: 12px;
            }
            .wr-share .wr-title {
                font-size: clamp(34px, 9vw, 56px);
            }
            .wr-preview {
                flex: 1 1 auto;
                min-height: 240px;
                display: flex;
                justify-content: center;
                align-items: center;
            }
            .wr-preview img {
                width: auto;
            }
            .wr-preview .wr-placeholder {
                aspect-ratio: 9 / 16;
            }
            .wr-preview img,
            .wr-preview .wr-placeholder {
                display: block;
                height: 100%;
                max-height: 100%;
                max-width: 100%;
                border-radius: 22px;
                box-shadow: 0 30px 60px -20px rgba(0, 0, 0, 0.7);
                -webkit-touch-callout: default;
            }
            .wr-placeholder {
                box-sizing: border-box;
                display: grid !important;
                place-items: center;
                padding: 20px;
                background: var(--w-glass);
                border: 1px solid var(--w-line);
                color: var(--w-ink2);
                font-size: 15px;
                text-align: center;
            }
            .wr-placeholder-box {
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 14px;
            }
            .wr-placeholder-box p {
                margin: 0;
                line-height: 1.45;
            }
            .wr-actions {
                display: flex;
                gap: 10px;
            }
            .wr-actions > * {
                flex: 1 1 0;
                min-width: 0;
            }
            .wr-btn {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                gap: 10px;
                min-height: 54px;
                box-sizing: border-box;
                padding: 6px 20px;
                border: 0;
                border-radius: 999px;
                font: inherit;
                font-size: 16px;
                font-weight: 800;
                line-height: 1.15;
                text-align: center;
                cursor: pointer;
                text-decoration: none;
                transition: transform 0.2s;
            }
            .wr-btn:active {
                transform: scale(0.98);
            }
            .wr-btn-main {
                background: var(--w-ink);
                color: var(--w-bg);
            }
            .wr-btn-main:hover {
                color: var(--w-bg);
            }
            .wr-btn-glass {
                background: var(--w-glass);
                border: 1px solid var(--w-line);
                color: var(--w-ink);
            }
            .wr-btn-glass:hover {
                color: var(--w-ink);
                background: rgba(255, 255, 255, 0.16);
            }
            .wr-btn[aria-disabled="true"] {
                opacity: 0.5;
                pointer-events: none;
            }
            .wr-feedback {
                margin: 0;
                min-height: 20px;
                font-size: 14px;
                font-weight: 700;
                text-align: center;
                color: var(--w-ink);
            }
            .wr-links {
                display: flex;
                justify-content: center;
                gap: 18px;
                font-size: 14px;
                font-weight: 700;
            }
            .wr-links a,
            .wr-links button {
                padding: 6px 2px;
                border: 0;
                background: none;
                font: inherit;
                color: var(--w-ink2);
                text-decoration: underline;
                text-underline-offset: 3px;
                cursor: pointer;
            }
            .wr-links a:hover,
            .wr-links button:hover {
                color: var(--w-ink);
            }

            /* Entrance: each .wr-anim rises in turn once its screen is seen. */
            .wr-anim {
                opacity: 0;
            }
            .wr-screen.is-in .wr-anim {
                animation: wr-rise 0.75s var(--ease-out) both;
                animation-delay: calc(var(--i, 0) * 110ms);
            }
            .wr-screen.is-in .wr-bar-fill {
                animation: wr-grow 0.9s var(--ease-out) both;
                animation-delay: calc(300ms + var(--i, 0) * 45ms);
            }
            @keyframes wr-rise {
                from {
                    opacity: 0;
                    transform: translateY(28px) scale(0.98);
                }
                to {
                    opacity: 1;
                    transform: none;
                }
            }
            @keyframes wr-grow {
                from {
                    transform: scaleY(0);
                }
            }
            @media (prefers-reduced-motion: reduce) {
                .wr-anim {
                    opacity: 1;
                }
                .wr-screen.is-in .wr-anim,
                .wr-screen.is-in .wr-bar-fill,
                .wr-screen.is-in .wr-orb::before,
                .wr-next {
                    animation: none;
                }
            }

            /* Preview-only full-screen card (wrapped.js, localhost ?card=1) */
            .wr-cardview {
                position: fixed;
                inset: 0;
                z-index: 2000;
                background: #000;
                display: grid;
                place-items: center;
            }
            .wr-cardview img {
                width: 100%;
                height: 100%;
                object-fit: contain;
            }

            @media (min-width: 700px) {
                .wr-screen {
                    padding-left: 48px;
                    padding-right: 64px;
                }
                .wr-tiles {
                    grid-template-columns: repeat(3, minmax(0, 1fr));
                }
            }
            /* Short screens (an iPhone SE is 375 × 667): tighter padding,
               smaller type, so the tallest screens still fit in one view. */
            @media (max-height: 740px) {
                .wr-screen {
                    padding-top: calc(env(safe-area-inset-top) + 64px);
                    padding-bottom: calc(env(safe-area-inset-bottom) + 70px);
                }
                .wr-screen[data-tone="share"] {
                    padding-bottom: calc(env(safe-area-inset-bottom) + 16px);
                }
                .wr-inner {
                    gap: 10px;
                }
                .wr-share {
                    gap: 8px;
                }
                .wr-big.wr-big-md {
                    font-size: clamp(64px, 19vw, 120px);
                }
                .wr-big.wr-big-sm {
                    font-size: clamp(48px, 14vw, 96px);
                }
                .wr-title {
                    font-size: clamp(34px, 9.5vw, 60px);
                }
                .wr-share .wr-title {
                    font-size: clamp(28px, 7.5vw, 44px);
                }
                .wr-label {
                    font-size: clamp(21px, 5.6vw, 30px);
                }
                .wr-sub,
                .wr-quote {
                    font-size: 15px;
                    line-height: 1.45;
                }
                .wr-chip {
                    padding: 7px 13px;
                    font-size: 14px;
                }
                .wr-tiles {
                    gap: 8px;
                    margin-top: 2px;
                }
                .wr-tile {
                    padding: 9px 11px;
                    border-radius: 16px;
                    gap: 2px;
                }
                .wr-tile b {
                    font-size: clamp(20px, 5.8vw, 28px);
                }
                .wr-tile span {
                    font-size: 12.5px;
                }
                .wr-tile-lg b {
                    font-size: clamp(30px, 9vw, 48px);
                }
                .wr-bars {
                    height: 96px;
                    padding-top: 8px;
                }
                .wr-chart-label {
                    margin-top: 4px;
                }
                .wr-preview {
                    min-height: 200px;
                }
                .wr-btn {
                    min-height: 46px;
                    padding: 4px 14px;
                    font-size: 15px;
                }
                .wr-feedback {
                    min-height: 0;
                }
                .wr-links {
                    font-size: 13px;
                }
            }
            @media (max-height: 640px) {
                .wr-big {
                    font-size: clamp(72px, 22vw, 140px);
                }
                .wr-list li {
                    padding: 8px 12px;
                }
            }
        </style>`;

/** Everything wrapped.js needs from the generator, as one JSON blob. */
function clientConfig(locale: SiteLocale): string {
    const json = JSON.stringify({
        locale,
        lang: HTML_LANG[locale],
        loginHref: loginHref(locale),
        dashboardHref: pathFor(locale, "/dashboard"),
        strings: wrappedFor(locale),
    });
    // Inside <script>: no "</script>" or "<!--" may appear, so every "<"
    // goes out as a JSON escape (still the same string once parsed).
    return json.replace(/</g, "\\u003c");
}

/** The brand mark, white, for the sample card (masked like logoSvg()). */
function sampleLogo(): string {
    return `<svg class="nm-logo" aria-hidden="true" focusable="false" viewBox="0 0 64 64" width="20" height="20"><mask id="nm-logo-w" maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="64"><path d="M32 20C26 14 10 14 9 32C8 46 18 58 25 58C28 58 30 56.5 32 56.5C34 56.5 36 58 39 58C46 58 56 46 55 32C54 14 38 14 32 20Z" fill="#fff"/><path d="M35 15C35 8 40 4 47 4C47 11 42 15 35 15Z" fill="#fff"/><path d="M22 32H42V37A10 10 0 0 1 32 47A10 10 0 0 1 22 37Z" fill="#000"/><rect x="24.5" y="24" width="5" height="10" rx="2.5" fill="#000"/><rect x="34.5" y="24" width="5" height="10" rx="2.5" fill="#000"/><path d="M32 45V51" stroke="#000" stroke-width="5" stroke-linecap="round"/></mask><rect width="64" height="64" fill="currentColor" mask="url(#nm-logo-w)"/></svg>`;
}

const FEATURE_TINTS = ["car", "pro", "cal", "wat", "fat"];

export function renderWrapped(locale: SiteLocale): string {
    const d = wrappedFor(locale);
    const t = d.teaser;
    const url = `${SITE}${pathFor(locale, SUFFIX)}`;
    const title = `${esc(d.meta.title)} — Nutrition MCP`;
    const nf = new Intl.NumberFormat(HTML_LANG[locale]);
    const pr = new Intl.PluralRules(HTML_LANG[locale]);
    // The sample's labels agree with the sample's numbers.
    const pick = (forms: PluralForms | string, n: number): string =>
        typeof forms === "string"
            ? forms
            : (forms[pr.select(n) as keyof PluralForms] ?? forms.other);
    const notice = translationNotice(locale, SUFFIX);
    const features = t.features
        .map(
            (f, i) =>
                `                    <li><span class="nm-dot nm-c-${FEATURE_TINTS[i % FEATURE_TINTS.length]}" aria-hidden="true"></span><span>${esc(f)}</span></li>`,
        )
        .join("\n");
    return `<!doctype html>
<html lang="${HTML_LANG[locale]}">
    <head>
        <title>${title}</title>
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta charset="utf-8" />
        <meta name="description" content="${attr(d.meta.description)}" />
        <meta property="og:title" content="${attr(d.meta.title)} — Nutrition MCP" />
        <meta property="og:description" content="${attr(d.meta.ogDescription)}" />
        <meta property="og:type" content="website" />
        <meta property="og:url" content="${url}" />
${OG_IMAGE_META}
        <meta name="twitter:title" content="${attr(d.meta.title)} — Nutrition MCP" />
        <meta name="twitter:description" content="${attr(d.meta.ogDescription)}" />
${localeHead(locale, SUFFIX)}
${ICON_LINKS}
        <meta name="theme-color" content="${THEME_COLOR_LIGHT}" />
${BASE_HEAD_ASSETS}
${WRAPPED_STYLE}
    </head>
    <body class="wr">
${generatedBanner("scripts/gen-wrapped.ts")}
${EMAIL_OFF_OPEN}
${THEME_PREPAINT}

${nav(locale, SUFFIX, undefined, { consent: false })}

        <main id="main" class="wr-main">
            <div id="wr-teaser">
                <section class="wr-wrap wr-hero" aria-labelledby="wr-title">
                    <div class="wr-hero-text">
                        <p class="nm-pill"><span class="wr-pill-dot" aria-hidden="true"></span>${esc(t.eyebrow)}</p>
                        <h1 class="nm-h1 wr-grad" id="wr-title">${esc(t.title)}</h1>
                        <p class="nm-lead">${esc(t.lead)}</p>
                        <div class="wr-inapp" id="wr-inapp" role="note" hidden>
                            <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
                            <p><strong>${esc(d.inApp.title)}</strong>${esc(d.inApp.text)} ${esc(d.inApp.howTo)}</p>
                        </div>
                        <div class="wr-cta">
                            <a class="nm-btn nm-btn-acc nm-btn-lg nm-btn-fw" id="wr-signin" href="${attr(loginHref(locale))}">${esc(t.signIn)}<i class="fa-solid fa-arrow-right" aria-hidden="true"></i></a>
                            <p class="wr-small">${esc(t.smallPrint)}</p>
                            <p class="wr-status" id="wr-status" role="status" hidden></p>
                        </div>
                        <noscript><p class="wr-small">${esc(d.noScript)}</p></noscript>
                    </div>
                    <div class="wr-sample" aria-hidden="true">
                        <div class="wr-sample-card">
                            <span class="wr-sample-tag">${esc(t.sampleLabel)}</span>
                            <span class="wr-sample-brand">${sampleLogo()}Nutrition MCP</span>
                            <p class="wr-sample-title">${esc(t.sampleTitle)}</p>
                            <p class="wr-sample-year">${nf.format(312)}</p>
                            <p class="wr-sample-title">${esc(pick(t.sampleDays, 312))}</p>
                            <div class="wr-sample-grid">
                                <div class="wr-sample-tile"><b>${nf.format(1046)}</b><span>${esc(pick(t.sampleMeals, 1046))}</span></div>
                                <div class="wr-sample-tile"><b>${nf.format(41)}</b><span>${esc(pick(t.sampleStreak, 41))}</span></div>
                                <div class="wr-sample-tile wr-sample-wide"><span>${esc(t.sampleTopFood)}</span><b>${esc(t.sampleTopFoodName)}</b></div>
                            </div>
                        </div>
                    </div>
                </section>
${notice ? `\n                <div class="translation-notice-band">\n${notice}\n                </div>\n` : ""}
                <section class="wr-wrap" aria-labelledby="wr-features-title">
                    <div class="nm-card wr-features">
                        <h2 id="wr-features-title">${esc(t.featuresTitle)}</h2>
                        <ul>
${features}
                        </ul>
                    </div>
                </section>
            </div>
            <div id="wr-app" class="wr-wrap wr-app"></div>
            <div id="wr-story" class="wr-story" hidden></div>
        </main>

${footer(locale, undefined, { consent: false })}

        <script type="application/json" id="wrapped-strings">${clientConfig(locale)}</script>
${SITE_SCRIPT}
        <script src="${versionedAssetUrl("/wrapped.js")}" defer></script>
${EMAIL_OFF_CLOSE}
    </body>
</html>
`;
}

if (import.meta.main) {
    for (const locale of Object.keys(WRAPPED) as SiteLocale[]) {
        const file =
            locale === "en" ? `./public/${FILE}` : `./public/${locale}/${FILE}`;
        await Bun.write(file, renderWrapped(locale));
        console.log(`wrote ${file}`);
    }
}
