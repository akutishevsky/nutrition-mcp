# Nutrition MCP

A remote MCP server for personal nutrition tracking — log meals with calories, macros, fiber, total and added sugar, saturated and trans fat, sodium (with an optional daily ceiling) and caffeine (optionally ingredient by ingredient), look up generic foods in USDA FoodData Central and packaged products by barcode in Open Food Facts, record where each nutrient value came from, save meals you eat often and log them again by name, log water, body weight, body measurements and sleep, review nutrition history, and import an existing food diary from another app, all through conversation. Alcohol tracking is opt-in and off by default. The website and the in-chat widgets are available in English, German, Spanish, French, Dutch, Polish, Italian, Ukrainian, Japanese, Turkish and Simplified Chinese; `set_language` picks the widget language.

[Help me pay for the servers on Patreon][patreon]

[patreon]: https://patreon.com/akutishevskyi

## Table of Contents

- [Quick Start](#quick-start)
- [Demo](#demo)
- [Tech Stack](#tech-stack)
- [MCP Tools](#mcp-tools)
- [MCP Resources](#mcp-resources)
- [Dashboard](#dashboard)
- [Self-hosting](#self-hosting)
    - [0. Get the code](#0-get-the-code)
    - [1. Supabase setup](#1-supabase-setup)
    - [2. Environment variables](#2-environment-variables)
    - [3. Google sign-in (optional)](#3-google-sign-in-optional)
    - [Keeping the database on your own machine](#keeping-the-database-on-your-own-machine)
- [Development](#development)
    - [Testing and quality](#testing-and-quality)
- [Connect to Claude.ai](#connect-to-claudeai)
- [Apple Health sync](#apple-health-sync)
- [Troubleshooting](#troubleshooting)
- [API Endpoints](#api-endpoints)
- [Deploy](#deploy)
- [Support & security](#support--security)
- [Data sources](#data-sources)
- [License](#license)

## Quick Start

Already hosted and ready to use — just connect it to your MCP client:

```
https://nutrition-mcp.com/mcp
```

**On Claude.ai:** open [Nutrition MCP in the Claude directory](https://claude.ai/directory/nutrition-mcp) and click **Connect** (see [Connect to Claude.ai](#connect-to-claudeai) below)

On first connect, sign in with Google or enter an email and password and choose **Create account**. Your data persists across reconnections. Trouble connecting? See [Troubleshooting](#troubleshooting).

By connecting you agree to the [Terms of Service](https://nutrition-mcp.com/terms); how your data is handled is in the [Privacy Policy](https://nutrition-mcp.com/privacy).

Switching from another tracker? See the [nutrition-app alternatives](https://nutrition-mcp.com/alternatives) — how it compares to [MyFitnessPal](https://nutrition-mcp.com/myfitnesspal-mcp), [Cronometer](https://nutrition-mcp.com/cronometer-mcp), [Lose It!](https://nutrition-mcp.com/lose-it-mcp), [MacroFactor](https://nutrition-mcp.com/macrofactor-mcp), [Yazio](https://nutrition-mcp.com/yazio-mcp), and [Lifesum](https://nutrition-mcp.com/lifesum-mcp). Bring your history with you: say "import my meals" and an importer opens in the chat, where you pick the CSV you exported from your old app, map its columns, and check what will be added before anything is saved. Exports from MyFitnessPal, Cronometer, Lose It! and MacroFactor are recognised automatically; any other CSV works by mapping its columns yourself. In clients that can't show in-chat panels, paste the export instead and the AI imports it for you. If your export has an alcohol column and you want it kept, turn alcohol tracking on before importing — the importer skips that column while tracking is off, and re-importing the same file later won't backfill it.

## Demo

[![Demo](https://img.youtube.com/vi/Y1EHbfimQ70/maxresdefault.jpg)](https://youtube.com/shorts/Y1EHbfimQ70)

Read the story behind it: [How I Replaced MyFitnessPal and Other Apps with a Single MCP Server](https://medium.com/@akutishevsky/how-i-replaced-myfitnesspal-and-other-apps-with-a-single-mcp-server-56ca5ec7d673)

## Tech Stack

- **Bun** — runtime and package manager
- **Hono** — HTTP framework
- **MCP TypeScript SDK v2** (`@modelcontextprotocol/server`) with **Zod 4** schemas — Model Context Protocol over Streamable HTTP, answering both the `2026-07-28` and the `2025-11-25` protocol revisions
- **Supabase** — PostgreSQL database + user authentication
- **OAuth 2.0** — authentication for Claude.ai and other MCP clients: per-client dynamic client registration (RFC 7591) with exact redirect-URI matching, mandatory PKCE (`S256`), token-endpoint client authentication (`none`, `client_secret_post`, `client_secret_basic`), codes and refresh tokens bound to the client they were issued to, `iss` on every authorization response (RFC 9207), and client secrets, access tokens, refresh tokens and codes stored only as a SHA-256 hash. Access tokens last 24 hours; refresh tokens last 90 days from their last use and rotate on every refresh; expired tokens and never-used client registrations are swept hourly

## MCP Tools

| Tool                       | Description                                                                                                                                                                                                                                     |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `log_meal`                 | Log a meal with description, type, calories, macros, fiber, total and added sugar, saturated and trans fat, sodium (mg), alcohol, caffeine (mg), notes — from text or a photo of your plate; each value records its source                      |
| `start_meal_import`        | Open the in-chat CSV importer: pick an export from another app, map its columns, preview, confirm                                                                                                                                               |
| `bulk_import_meals`        | Write up to 50 imported rows per call — each row validated, duplicates skipped so a re-send is safe while the timezone is unchanged                                                                                                             |
| `lookup_barcode`           | Look up a packaged product's label nutrition by barcode via Open Food Facts, including added sugar when listed (read from a photo or typed; data © OFF contributors, ODbL)                                                                      |
| `search_foods`             | Search USDA FoodData Central generic foods by English name; up to 10 candidates with their ids and macros per 100 g                                                                                                                             |
| `get_food_macros`          | USDA FoodData Central values for one generic food by its id, per 100 g or scaled to `amount_g`, with its listed portion sizes                                                                                                                   |
| `get_meals_today`          | Get all meals logged today, one compact line per meal with its id; `detail: "full"` adds notes                                                                                                                                                  |
| `get_meals_by_date`        | Get meals for a specific date (YYYY-MM-DD), one compact line per meal; `detail: "full"` adds notes                                                                                                                                              |
| `get_meals_by_date_range`  | Get meals between two dates (inclusive), up to 31 days per call; one compact line per meal, `detail: "full"` adds notes                                                                                                                         |
| `search_meals`             | Search past meals by keyword (including ingredient names) and saved meals by name, grouped into recurring variations (counts, last logged, typical macros)                                                                                      |
| `get_nutrition_summary`    | Daily nutrition totals + goal progress for a date range, up to 92 days per call                                                                                                                                                                 |
| `get_digest`               | A digest of one period (yesterday, today so far, the last 7 or 30 days): calories and nutrients against goals, trends, water and weight, meals or logging habits, and highlights from the user's own log                                        |
| `update_meal`              | Update any fields of an existing meal                                                                                                                                                                                                           |
| `delete_meal`              | Delete a meal by ID                                                                                                                                                                                                                             |
| `save_meal`                | Save a meal under a name, with values per serving and optional ingredients, to log again later                                                                                                                                                  |
| `log_saved_meal`           | Log a saved meal, scaled by servings, with single ingredients set to the amount eaten or left out                                                                                                                                               |
| `get_saved_meals`          | List saved meals with their values and ingredients, optionally filtered by name                                                                                                                                                                 |
| `update_saved_meal`        | Change a saved meal's name, values or ingredients; meals already logged from it keep theirs                                                                                                                                                     |
| `delete_saved_meal`        | Delete a saved meal; meals already logged from it keep their values                                                                                                                                                                             |
| `plan_meal`                | Put a saved or described meal on the calendar ahead of time; it counts toward no total, goal or trend until confirmed. With a connected partner, `plan_for` puts it on their plan or on both                                                    |
| `get_meal_plan`            | List planned meals by day (default today and the next 6 days, up to 31), each day projected with the meals already logged against the goals. `whose: "partner"` shows a connected partner's planned meals and shared goals                      |
| `confirm_planned_meal`     | Log a planned meal as eaten, at its planned time once that has passed, and remove it from the plan                                                                                                                                              |
| `update_planned_meal`      | Move a planned meal or change its meal type, description or notes                                                                                                                                                                               |
| `delete_planned_meal`      | Remove a planned meal from the plan, or one you added to your partner's plan                                                                                                                                                                    |
| `set_nutrition_goals`      | Set daily calorie, macro, fiber and water targets to reach, total-sugar/added-sugar/saturated-fat/alcohol/caffeine/sodium limits to stay under, plus an optional target weight                                                                  |
| `get_nutrition_goals`      | Get the current daily targets and limits                                                                                                                                                                                                        |
| `get_goal_progress`        | Get intake vs. targets and limits for a given day (default: today), plus latest weight vs. target                                                                                                                                               |
| `log_water`                | Log a hydration entry in milliliters                                                                                                                                                                                                            |
| `get_water_today`          | Get today's water intake total and entries                                                                                                                                                                                                      |
| `get_water_by_date`        | Get water intake for a specific date                                                                                                                                                                                                            |
| `delete_water`             | Delete a water log entry by ID                                                                                                                                                                                                                  |
| `log_active_calories`      | Log energy burned in exercise (active calories, kcal) beside intake; never changes the calorie goal                                                                                                                                             |
| `get_active_calories`      | List active calories for a day or a date range, with per-day burned and counted totals                                                                                                                                                          |
| `delete_active_calories`   | Delete an active-calories entry by ID                                                                                                                                                                                                           |
| `log_sleep`                | Log a night's main sleep: minutes asleep, with optional bed and wake times; one entry per wake-up date, never overwritten                                                                                                                       |
| `get_sleep`                | List sleep for a night or a date range (up to 92 days), with the average over the nights logged                                                                                                                                                 |
| `delete_sleep`             | Delete a sleep entry by ID                                                                                                                                                                                                                      |
| `log_weight`               | Log a body-weight measurement in kg or lb (converted and stored server-side)                                                                                                                                                                    |
| `get_weight_today`         | Get today's weight entries                                                                                                                                                                                                                      |
| `get_weight_by_date`       | Get weight entries for a specific date                                                                                                                                                                                                          |
| `get_weight_by_date_range` | Get weight entries between two dates (inclusive), grouped by day, up to 366 days per call                                                                                                                                                       |
| `get_weight_trends`        | Weight trend: smoothed trend weight, weekly rate, latest, overall change, min/max, goal progress; widget zooms to 7 days, 30 days, 90 days, 1 year or all history                                                                               |
| `update_weight`            | Update an existing weight entry                                                                                                                                                                                                                 |
| `delete_weight`            | Delete a weight entry by ID                                                                                                                                                                                                                     |
| `set_weight_unit`          | Set the preferred weight unit (`kg` or `lb`; null to clear)                                                                                                                                                                                     |
| `log_body_measurement`     | Log a tape measurement (waist, hips, neck, chest, shoulders, upper arm, forearm, thigh, calf) in cm or in                                                                                                                                       |
| `get_body_measurements`    | List body measurements by day, optionally for one site; last 30 days by default, up to 366 days per call                                                                                                                                        |
| `update_body_measurement`  | Update a measurement's value, unit, time or notes (the site is fixed)                                                                                                                                                                           |
| `delete_body_measurement`  | Delete a body measurement by ID                                                                                                                                                                                                                 |
| `set_length_unit`          | Set the preferred length unit (`cm` or `in`; null to clear)                                                                                                                                                                                     |
| `get_trends`               | 7/14/30-day averages, std dev, streaks, best/worst day; `group_by` week/month/quarter/year averages per calendar period, per logged day, against the targets then in effect                                                                     |
| `get_meal_patterns`        | Pre-aggregated behavioural patterns (breakfast effect, late dinner, weekend vs weekday, outliers)                                                                                                                                               |
| `export_all_data`          | Export everything stored about you — logs, saved meals and ingredients, where each nutrient value came from, goals, profile, account, telemetry, app connections and the Apple Health sync record — as one ZIP of CSVs + README; 60-minute link |
| `get_profile`              | Get timezone (+ local date/time), widget language, weight and length units, widget display, alcohol tracking and Apple Health sync status in one call                                                                                           |
| `set_timezone`             | Set the user's IANA timezone (e.g. `America/Los_Angeles`)                                                                                                                                                                                       |
| `set_language`             | Set the UI language for in-chat widgets (dashboards, charts) — not the language the AI replies in                                                                                                                                               |
| `get_current_time`         | Get the current date and time in the user's timezone, plus the UTC instant — for hosts with no clock in context                                                                                                                                 |
| `set_widget_display`       | Enable or disable the in-chat visual widgets (dashboards, rings, charts), choose whether they open expanded, and pin up to three nutrients under the calorie gauge on the meal-logged card; enabled, collapsed and unpinned by default          |
| `set_alcohol_tracking`     | Turn alcohol tracking on or off (off by default) and choose US standard drinks or UK units; turning it off hides alcohol rather than deleting it                                                                                                |
| `set_activity_credit`      | Choose the share (0–100%, default 100) of active calories that counts against calorie intake                                                                                                                                                    |
| `delete_account`           | Permanently delete the user's Nutrition MCP account and all data it stores about them                                                                                                                                                           |

### A shorter tool list

Every tool's schema together is about 170 kB, which is a lot for a self-hosted model with a small context window. Add `?tools=` to the connector URL to load only the groups you use:

```
https://nutrition-mcp.com/mcp?tools=meals,water
```

That example is about a third of the size. Without the parameter every tool is available.

| Group      | Tools                                                                                                                                                        |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `meals`    | `log_meal`, `update_meal`, `delete_meal`, `get_meals_today`, `get_meals_by_date`, `get_meals_by_date_range`, `search_meals`                                  |
| `import`   | `start_meal_import`, `bulk_import_meals`                                                                                                                     |
| `saved`    | `save_meal`, `get_saved_meals`, `log_saved_meal`, `update_saved_meal`, `delete_saved_meal`                                                                   |
| `plans`    | `plan_meal`, `get_meal_plan`, `confirm_planned_meal`, `update_planned_meal`, `delete_planned_meal`                                                           |
| `foods`    | `lookup_barcode`, `search_foods`, `get_food_macros`                                                                                                          |
| `water`    | `log_water`, `get_water_today`, `get_water_by_date`, `delete_water`                                                                                          |
| `weight`   | `log_weight`, `get_weight_today`, `get_weight_by_date`, `get_weight_by_date_range`, `get_weight_trends`, `update_weight`, `delete_weight`, `set_weight_unit` |
| `body`     | `log_body_measurement`, `get_body_measurements`, `update_body_measurement`, `delete_body_measurement`, `set_length_unit`                                     |
| `activity` | `log_active_calories`, `get_active_calories`, `delete_active_calories`, `set_activity_credit`                                                                |
| `sleep`    | `log_sleep`, `get_sleep`, `delete_sleep`                                                                                                                     |
| `goals`    | `set_nutrition_goals`, `get_nutrition_goals`, `get_goal_progress`                                                                                            |
| `insights` | `get_nutrition_summary`, `get_digest`, `get_trends`, `get_meal_patterns`                                                                                     |
| `settings` | `set_language`, `set_alcohol_tracking`, `set_widget_display`                                                                                                 |
| `account`  | `export_all_data`, `delete_account`                                                                                                                          |

`get_current_time`, `get_profile` and `set_timezone` are always included. To import alcohol from another app's export, add `settings` too: `set_alcohol_tracking` has to be on before the import. An unknown group name is refused with the list of valid ones. The groups only change which tools the AI sees, not what your account can do, so they are not an access control.

## MCP Resources

| URI                          | Description                                                                       |
| ---------------------------- | --------------------------------------------------------------------------------- |
| `nutrition://weekly-summary` | Rolling 7-day digest (averages vs targets, best/roughest day) for proactive pulls |

## In-chat widgets

On hosts that support MCP Apps, the tools also draw a card in the chat. Each card carries the same figures as the text answer:

- **Nutrition summary** (`get_nutrition_summary`) and **meal logged** (`log_meal`, `update_meal`, `log_saved_meal`): a half-gauge of calories. For one day the arc is split into meals; for a range it shows the average against the peak day. **Show more** opens the nutrients: each one has its own mini gauge and, expanded, the meals and ingredients it came from, plus a by-day strip for a range and calories by meal. Sodium and saturated and trans fat are in that list. The meal-logged card only appears once goals are set.
- **Goal progress** (`get_goal_progress`): intake against targets and limits for a day, and latest weight against the target weight.
- **Trends** (`get_trends`): a 7/14/30-day toggle and a nutrient switcher over a bar chart, with one card per nutrient.
- **Weight trends** (`get_weight_trends`): weight over time, zoomed to 7 days, 30 days, 90 days, 1 year or all history.
- **Digest** (`get_digest`): one period in collapsible sections — calories and nutrients against goals, trends, water and weight, meals or logging habits, and highlights.
- **Meal plan** (`get_meal_plan`): one bar per day of the range, built from the day's meals, with logged meals solid and planned ones dashed, against the calorie goal. A day that goes over shows by how much and which limits it crosses, and a day with only a little planned is marked as not planned yet. Tap a day to see its meals. A partner's plan shows their planned meals against the goals they share, never what they logged, and a meal a partner added to your plan is marked with their name.
- **Import** (`start_meal_import`): the CSV importer. The file is read in the browser, mapped, and previewed before anything is saved.

Cards follow the light or dark theme of the host and the language set with `set_language`. They are on by default; `set_widget_display` turns them off, and the text answers are unchanged. Its `expanded` option makes every card open with its Show more detail already showing, and `pinned_metrics` keeps up to three nutrients (protein, sodium, fiber and so on) under the calorie gauge on the meal-logged card.

## Dashboard

The same data is also on a web dashboard at [nutrition-mcp.com/dashboard](https://nutrition-mcp.com/dashboard) (and `/{locale}/dashboard` in the nine other site languages). Sign in with the account your AI app uses, through the same sign-in page; there is no separate account. It has four tabs — **Today**, **History** (a calendar and search over meals and saved meals), **Trends** and **Body** (weight and measurements) — and the cards are the in-chat widgets, fed by the same tools. It refreshes itself every minute while the tab is visible. Every other page of the site links to it from the header (next to **Connect**) and the phone menu, and the landing page points to it from the examples section.

- **Read-only:** nothing is logged, changed or deleted from the dashboard; changes still go through your AI app. Reading data there does not count as a tool call, so it adds no telemetry rows.
- **Session:** a strictly necessary `__Host-nm_dash` cookie holding a random value, stored on the server only as a hash. A session ends after 7 days without use, 30 days after sign-in at the latest, or at once on **Sign out**; deleting your account ends it too. Each session is a `dashboard_session` row in `connections.csv`.
- **No analytics:** the dashboard pages load no analytics and show no cookie banner, and they are not indexed by search engines.
- **Wrapped:** a yearly recap of your log at [nutrition-mcp.com/wrapped](https://nutrition-mcp.com/wrapped) (and `/{locale}/wrapped`), behind the same sign-in. In December it covers the current year so far; from January to November, the year before. The page has no year switcher; a `?year=` in the link is honoured only for the current or the previous year (in your timezone), any other value falls back to that default year, and signing in from the page returns to `/wrapped` without it. The figures are computed from your logs on each request and never stored, and the recap needs at least 14 logged days. The shareable PNG card is drawn in your browser and never uploaded; sharing it goes through your device's own share dialog, or it is downloaded, as you choose. The page is read-only and loads no analytics, signed in or not. From December 1 to January 15 a sticker on the landing page links to it.
- **Meal partner:** two people can connect their accounts at [nutrition-mcp.com/partner](https://nutrition-mcp.com/partner) (and `/{locale}/partner`), one partner at a time. One signs in and creates an invite link, which works once and for 24 hours; the other opens it, signs in to their own account and accepts. Each then sees the other's planned meals and their calorie, protein, carbs and fat goals, and can add planned meals to the other's plan from chat. Logged meals, notes, weight and everything else stay private, and only the owner of a plan can log it as eaten. Either person can disconnect on the same page at any time, which ends it for both; meals already planned stay. Apart from signing out, this is the only place on the site that changes anything in your account.

## Self-hosting

For Cloudflare hosting options and an independent Workers reference, see
[Cloudflare hosting and email authentication](docs/cloudflare-hosting.md). The guide
distinguishes running this Bun/Supabase application in a container from adapting a
smaller feature set to Workers and D1.

### 0. Get the code

```bash
git clone https://github.com/akutishevsky/nutrition-mcp.git
cd nutrition-mcp
bun install
cp .env.example .env   # fill in real values as you go through the steps below
```

Requires Bun 1.x. The Dockerfile pins `oven/bun:1.5.0`, because it compiles the server with Bun's experimental ahead-of-time compiler.

`bun run gen:all` regenerates the public site pages without starting the server.

> **Making it yours:** The public site includes the maintainer's personal bits — Google Analytics, Microsoft Clarity, Patreon/GitHub/contact links, and the `nutrition-mcp.com` domain. Run `bun run gen:all` to produce the public pages, then `bun run depersonalize` to strip the personal bits in one pass (the consent-gated analytics snippet, the consent banner and the footer "Cookie settings" button, plus the analytics CSP hosts, the Support/Contact sections, social links, and the domain → a `your-domain.com` placeholder). Use `bun run depersonalize --dry` to preview without writing. Afterwards, swap in your own `public/og.png`, `favicon.ico`, `favicon.svg`, `apple-touch-icon.png`, `icon-192.png` and `icon-512.png`, replace the domain placeholder with your real domain, and rewrite the analytics paragraphs of the privacy policy and terms (`src/copy/legal*.ts`), which still name both services. Its edits to the generated pages are undone by `bun run gen:all` — to regenerate, first change the sources it reads from (in `scripts/site-partials.ts`, either your own `GA_MEASUREMENT_ID` / `CLARITY_PROJECT_ID`, which `analyticsHead()` loads only after a visitor accepts the consent banner, or `ANALYTICS_ENABLED` set to false to drop the snippet, banner and button altogether; `SITE` in `src/routes.ts`), then run it again. This script only touches the generated files under `public/`, the import widget's support address, `src/index.ts` and the security.txt contact in `src/security-txt.ts` (blanked, so `/.well-known/security.txt` answers 404 until you set your own) — it doesn't touch this README or `SECURITY.md`, so if you're publishing your own fork, rewrite `SECURITY.md` for your deployment and also edit or remove the Patreon line near the top of this file and the Medium link in [Demo](#demo).

### 1. Supabase setup

These steps use a hosted Supabase project. To run the database yourself, see [Keeping the database on your own machine](#keeping-the-database-on-your-own-machine).

1. Create a [Supabase](https://supabase.com) project.
2. Enable **Email Auth** (Authentication → Providers → Email) and disable email confirmation.
3. Apply the schema. The full schema lives in [`supabase/migrations/`](supabase/migrations/). With the [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started):

    ```bash
    supabase link --project-ref <your-project-ref>
    supabase db push --remote   # on CLI versions before 3, leave out --remote
    ```

    This creates every table, index, RLS policy, and foreign key the app needs. No local Postgres is involved — migrations run against your hosted project.

4. Copy the **service role key** from Project Settings → API and use it as `SUPABASE_SECRET_KEY`.

### 2. Environment variables

| Variable                    | Description                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SUPABASE_URL`              | Your Supabase project URL                                                                                                                                                                                                                                                                                                                                                  |
| `SUPABASE_SECRET_KEY`       | Supabase service role key (bypasses RLS)                                                                                                                                                                                                                                                                                                                                   |
| `OAUTH_CLIENT_ID`           | _(optional, legacy)_ ID of the pre-registration static OAuth client. Clients now register themselves via `POST /register`; this only keeps older connections working until the legacy client is retired                                                                                                                                                                    |
| `OAUTH_CLIENT_SECRET`       | _(optional, legacy)_ Secret of the legacy static OAuth client                                                                                                                                                                                                                                                                                                              |
| `ALLOWED_ORIGINS`           | _(optional)_ Comma-separated list of extra browser origins allowed to call `/mcp` via CORS — `localhost`/`127.0.0.1` on any port are always allowed regardless                                                                                                                                                                                                             |
| `GOOGLE_CLIENT_ID`          | _(optional)_ Google OAuth client ID for "Sign in with Google"                                                                                                                                                                                                                                                                                                              |
| `GOOGLE_CLIENT_SECRET`      | _(optional)_ Google OAuth client secret                                                                                                                                                                                                                                                                                                                                    |
| `OFF_USER_AGENT`            | Open Food Facts User-Agent for barcode lookups, in the form `AppName (email)`                                                                                                                                                                                                                                                                                              |
| `USDA_API_KEY`              | _(optional)_ USDA FoodData Central API key for `search_foods` and `get_food_macros`; without it those tools report that USDA data is not configured                                                                                                                                                                                                                        |
| `PATREON_CLIENT_ID`         | _(optional)_ Patreon OAuth client ID, for showing recent posts on the landing page's Support section                                                                                                                                                                                                                                                                       |
| `PATREON_CLIENT_SECRET`     | _(optional)_ Patreon OAuth client secret                                                                                                                                                                                                                                                                                                                                   |
| `PATREON_CAMPAIGN_ID`       | _(optional)_ Patreon campaign ID to fetch posts from                                                                                                                                                                                                                                                                                                                       |
| `PATREON_ACCESS_TOKEN`      | _(optional)_ Creator's Access Token from Patreon's client management page — one-time bootstrap seed, see below                                                                                                                                                                                                                                                             |
| `PATREON_REFRESH_TOKEN`     | _(optional)_ Creator's Refresh Token from the same page — one-time bootstrap seed, see below                                                                                                                                                                                                                                                                               |
| `PUBLIC_BASE_URL`           | _(optional)_ Public origin (e.g. `https://your-domain.example`) that the Apple Health shortcut is pointed at and that the AI names for the meal partner page. Set it on any deploy that is not `nutrition-mcp.com`; without it, a phone paired on that deploy is sent to the production site                                                                               |
| `HEALTH_SYNC_SHORTCUT_URL`  | _(optional, build time)_ `https://www.icloud.com/shortcuts/…` link to the published **Nutrition MCP Health** shortcut, shown as the install button on `/apple-health`. A Dockerfile build argument like `NOINDEX`; unset, the page says the shortcut is coming soon                                                                                                        |
| `PORT`                      | Server port (default: `8080`)                                                                                                                                                                                                                                                                                                                                              |
| `NOINDEX`                   | _(optional)_ Any non-empty value sends `X-Robots-Tag: noindex, nofollow` on every response and leaves Google Analytics, Clarity and the consent banner (with its footer "Cookie settings" button) out of the generated pages, for a dev or staging deploy. Must be set at build time too, since the pages are generated during the build                                   |
| `ADDED_SUGAR_REQUIRED_FROM` | _(optional)_ ISO-8601 instant (a date, or a date-time with an offset) from which `log_meal` / `update_meal` refuse a `sugar_g` given without `added_sugar_g`. Unset, empty or unparseable leaves the rule off. Set it well after the deploy that first advertised `added_sugar_g`: hosts cache the tool list for days, and a client on an older list cannot send the field |

Legacy only — a fresh deploy doesn't need these, since every client registers its own credentials via `POST /register`. To set the optional `OAUTH_CLIENT_*` pair for the legacy static client:

```bash
bun run generate-oauth-creds
```

or manually:

```bash
openssl rand -hex 16   # use as OAUTH_CLIENT_ID
openssl rand -hex 32   # use as OAUTH_CLIENT_SECRET
```

> **Patreon posts, one-time setup:** `PATREON_ACCESS_TOKEN` / `PATREON_REFRESH_TOKEN` are only ever read once, at server boot, to seed the `patreon_tokens` table if it's still empty — the server refreshes and stores its own pair from then on, so leaving these two set permanently is safe (every later boot is a no-op). You never need to touch the database by hand.

### 3. Google sign-in (optional)

Email/password works out of the box. To also offer **"Continue with Google"**,
follow [`docs/google-auth-setup.md`](docs/google-auth-setup.md) to create a
Google OAuth client, enable the Google provider in Supabase, and set
`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`. This adds the `POST /authorize/google`
and `GET /auth/google/callback` routes — see [API Endpoints](#api-endpoints).

### Keeping the database on your own machine

Supabase is Postgres plus auth and file storage, and all of it runs in Docker. The server uses all three, so a bare Postgres or SQLite database is not enough.

**To try it out**, use the [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started) from the repository root:

```bash
supabase init     # creates supabase/config.jsonc
supabase start    # starts the stack and applies supabase/migrations/
```

`supabase start` prints the API URL (port `54321`) and the secret key. This stack is meant for development: it uses well-known default credentials and listens on all network interfaces, so don't keep real data in it on a network you don't trust.

**For long-term use**, set up [self-hosted Supabase](https://supabase.com/docs/guides/self-hosting/docker) with its own generated secrets. Set `ENABLE_EMAIL_AUTOCONFIRM=true` in its environment file so sign-up works without a mail server, then apply the schema from this repository (Supabase CLI 3):

```bash
supabase db push --remote='postgresql://postgres.<POOLER_TENANT_ID>:<POSTGRES_PASSWORD>@<host>:5432/postgres'
```

Run it again whenever you update, before starting the new version of the server.

**Then start the server** against either one, here with the [prebuilt image](#prebuilt-image):

```bash
docker run -p 8080:8080 \
    -e SUPABASE_URL=http://<your-lan-ip>:54321 \
    -e SUPABASE_SECRET_KEY=<secret-key> \
    -e PUBLIC_BASE_URL=http://localhost:8080 \
    ghcr.io/akutishevsky/nutrition-mcp:latest
```

- The API port is `54321` for the CLI stack and `8000` for self-hosted Supabase.
- `SUPABASE_URL` has to be reachable from both the container and your browser, because export download links are built from it. Inside the container, `localhost` is the container itself, so use the machine's LAN address or a domain name.
- MCP clients on the same machine can connect to `http://localhost:8080/mcp`. Claude.ai connects from Anthropic's servers, so it needs the server on a public HTTPS address.
- Your data is stored in your own database, but the AI client you connect still sees what it reads and writes, and barcode and USDA lookups still call those services.

## Development

```bash
bun install
cp .env.example .env   # fill in your credentials — see Self-hosting above for what to put here
bun run dev             # regenerates public/ pages, then starts with hot reload on http://localhost:8080
```

The generated pages under `public/` (index, tools, privacy, terms, login, `/alternatives`, locale mirrors, `sitemap.xml`) are build artifacts, not tracked in git — they're regenerated on every Docker build, in CI, and once at each `bun run dev` start. `--watch` only restarts the `src/index.ts` process on save, so it does **not** rerun generation — after editing `src/copy/`, `src/routes.ts`, or `scripts/site-partials.ts`, run `bun run gen:all` yourself to pick up the change.

### Testing and quality

```bash
bun test                # run the test suite
bun run format           # format with bun fmt (4-space indentation)
bun run format:check     # verify the tree is formatted
bun run typecheck        # typecheck src/ (bun check)
```

CI runs `format:check` and `typecheck` on every PR; `typecheck` is scoped to `src/`, so a type error in a test file or under `scripts/` won't be caught by it.

For in-chat widget development (`public/widgets/`), `bun run harness` starts a local host simulator so you can test widgets without a real MCP client.

## Connect to Claude.ai

1. Open [Nutrition MCP in the Claude directory](https://claude.ai/directory/nutrition-mcp)
2. Click **Connect**
3. Sign in or register when prompted
4. Done — Claude can now use your nutrition tools

Alternatively, add `https://nutrition-mcp.com/mcp` as a custom connector under **Customize → Connectors**. If you reconnect later, sign in with the same email and password to keep your data.

## Apple Health sync

An optional iOS Shortcut, **Nutrition MCP Health**, copies your daily totals into Apple Health on your iPhone (iOS 27 or later — the shortcuts keep their connection with Shortcuts' storage actions, new in iOS 27): calories (Dietary Energy), protein, carbohydrates, total fat, fiber and caffeine, plus water if you opt in when connecting. Alcohol is never sent, and neither are sodium, saturated and trans fat or sugar. There is no app to install and no new MCP tool — your AI app keeps doing the logging, and the shortcut only reads finished days. The setup guide — install link, connecting, automations and everyday use — is at [nutrition-mcp.com/apple-health](https://nutrition-mcp.com/apple-health); how the shortcut is built is in [docs/apple-health-shortcut.md](docs/apple-health-shortcut.md).

- **Connecting:** run the shortcut on your iPhone. It asks whether to include water and whether to send the last 7 days too, then opens a sign-in page in Safari — sign in with the same account your AI app uses. The page hands control back to the shortcut, which finishes connecting. The connect link works once, for 30 minutes, and only the iPhone that started it can finish it.
- **What arrives:** only finished days. A day counts as finished at 05:00 the next morning in your timezone, so yesterday appears after 05:00 today and today is never in Health. Each day is one entry per type at 12:00, labelled "Shortcuts". Every sync looks back over the last 7 finished days, so a missed morning catches up by itself.
- **Later changes:** a meal added to a day that was already sent follows as a small extra entry (12:01, 12:02, …) while the day is within those 7 days. Health cannot lower a value, so a deleted or smaller meal leaves Health higher and the shortcut shows a notice saying how to fix the day by hand.
- **When it runs:** whenever one of its automations fires — opening the Health app, stopping your alarm, optionally plugging in — or when you choose **Sync now** in the shortcut.
- **What the server keeps:** the connection, and for 8 days what it sent, so a day is sent once and afterwards only topped up. Both are in your data export (`health_sync.csv`, and a `health_sync` row in `connections.csv`). The connection ends after 90 days without a sync and 365 days after connecting at the latest; **Disconnect** in the shortcut, or deleting your account, removes it at once. Nothing is ever removed from Apple Health — that data is on your iPhone.
- **Your profile timezone** decides where one day ends. If you never set one, the timezone your iPhone reported when connecting is used. `get_profile` shows whether the sync is connected and which day it has sent through.

### Active calories from Apple Health (optional)

A second, separate shortcut, **Nutrition MCP Activity**, works the other way round: it reads your **Active Energy** total for today and the 2 days before from Apple Health and sends only those daily totals, which become your active calories beside what you ate. It reads nothing else from Health and never changes the calorie goal. It pairs through the same sign-in, has its own connection (so disconnecting one shortcut leaves the other connected), and is built step by step in [docs/apple-health-activity-shortcut.md](docs/apple-health-activity-shortcut.md).

- **One entry per day:** each day is that day's whole Active Energy total, replaced on every sync, so syncing often never counts a day twice. A 0 sends and removes nothing.
- **Hand-logged workouts:** on a day it has sent, active calories logged in chat stay listed but aren't added on top, because the watch's total already includes them.
- **Your data:** those days are rows with `source` `apple_health` in `active_calories.csv`, and the connection is a `health_activity_sync` row in `connections.csv`.

## Your data

`export_all_data` returns everything stored about the account as one ZIP, behind a link that expires after 60 minutes. Each export replaces the last. The ZIP holds:

- `meals.csv` and `meal_items.csv` — every meal and its ingredients, with the source of each nutrient value. `meals.csv` uses the importer's column names, so it can be imported again.
- `saved_meals.csv` and `saved_meal_items.csv` — saved meals and their ingredients.
- `planned_meals.csv` and `planned_meal_items.csv` — the meal plan: meals planned ahead and not yet logged, and their ingredients.
- `partner.csv` — the connection to a meal-planning partner or an open invite, if there is one, and which logged meals carry a partner's text.
- `water.csv`, `active_calories.csv`, `sleep.csv`, `weight.csv` and `body_measurements.csv` — every entry.
- `goals.csv` and `goals_history.csv` — current targets and limits, and how they changed.
- `profile.csv` and `account.csv` — settings and account details.
- `telemetry.csv` — the tool-call log kept for the account.
- `connections.csv` — the apps connected to the account, including the Apple Health sync link and each signed-in dashboard session.
- `personal_api_keys.csv` — names, permissions and timestamps for personal API keys, without secrets.
- `health_sync.csv` — the days sent to Apple Health in the last 8 days.
- `README.txt` — the timezone the timestamps are written in, which columns are in milligrams, and which files can be imported.

Every timestamp has a `timezone` column next to it, and each file has its header even when it has no rows.

## Troubleshooting

The full version, in 11 languages, is at [nutrition-mcp.com/tools#troubleshooting](https://nutrition-mcp.com/tools#troubleshooting). In short:

- **Won't connect, or keeps asking to sign in:** remove the connector and add it again with exactly `https://nutrition-mcp.com/mcp`, then sign in with the same email and password (or Google account) as before — your data belongs to the account, not the connection. It stays connected as long as you use it at least every 90 days.
- **`{"error":"session_expired"}` on the sign-in page:** the page is valid for 10 minutes and resets when the server restarts; reload it or start connecting again. `session_mismatch` means sign-in was finished in a different browser from the one that opened it.
- **Can't sign in / forgot password:** use **Sign in** for an existing account — a wrong email or password shows "Wrong email or password" and never creates a new account; **Create account** is only for a first visit. If you signed up with Google, use **Continue with Google**. There is no self-service reset yet — email anton@nutrition-mcp.com from your account's address.
- **History gone after reconnecting:** each email is a separate account; sign in with the one you used originally.
- **The AI answers but doesn't log:** check the connector is enabled for the conversation, ask explicitly, and approve tool permission prompts.
- **Meals on the wrong day:** days follow your timezone (UTC until you set one). Set it with `set_timezone`; past entries regroup, but one given a specific time while the timezone was wrong keeps that moment — fix it with `update_meal`. Set it before importing history: re-importing another app's file after a timezone change adds the rows again (a Nutrition MCP export is recognized and not duplicated).
- **No charts or cards:** widgets need a host that supports MCP Apps; after `set_widget_display`, start a new conversation. The meal-logged card only appears once goals are set.
- **Importer won't open or can't save:** ask the AI to import the file itself with `bulk_import_meals` (duplicates are skipped, so re-sending is safe as long as your timezone hasn't changed in between; set it before the first import). If you use the importer panel and want an alcohol column kept, turn alcohol tracking on first; the panel skips it while tracking is off.
- **"Rate limit exceeded" / "Too many failed authentication attempts":** 60 requests a minute per account, 30 a minute per network on the sign-in pages. After 20 rejected connection attempts in a row, a network is paused for 5 minutes, growing to at most an hour — usually an old connector retrying; remove and re-add it.
- **Barcode not found or wrong:** data comes from Open Food Facts (8–14 digits, no caffeine data; added sugar only when the product lists it, marked when Open Food Facts estimated it from the ingredients); when no product is found, the name or a label photo can supply the figures instead.
- **USDA data unavailable until a time is named:** USDA FoodData Central lookups (`search_foods`, `get_food_macros`) share one hourly quota across all users. After USDA's limit is reached, or when the key's hourly allowance is nearly used up, lookups pause for 60 minutes; each user is also capped at 30 lookups per hour. Foods looked up in the last 30 days keep working during a pause. USDA's names are in English, so search with English food names.
- **Yesterday isn't in Apple Health yet:** days are sent once they are finished, at 05:00 the next morning in your timezone; the next sync after that (opening Health, stopping your alarm, or **Sync now**) brings it. Every sync covers the last 7 days.
- **Apple Health shows more than chat:** Health can't lower a value it already has. Delete that day's entries from Shortcuts under Health → Browse → Nutrition → (type) → Show All Data and enter the right total by hand. Never use "Delete All Data from Shortcuts" — it also removes what your other shortcuts logged. If every day looks doubled, another app writes the same types; switch one off under Health → Sharing → Apps.
- **Apple Health sync stopped:** run **Nutrition MCP Health** by hand to see why. If it asks to connect again (90 days without a sync, 365 days after connecting, or after Disconnect), sign in on the page it opens within 30 minutes. If it only syncs by hand, check its automations are on and set to Run Immediately; if a notice says a day didn't reach Health, allow Shortcuts to write every nutrition type under Health → Sharing → Apps → Shortcuts.
- **Export link doesn't work:** links expire after 60 minutes and each export replaces the last; ask for a fresh one. An export reporting 0 meals when you expected history usually means you signed in with a different email.
- **Deleting your account:** `delete_account` permanently removes everything after you confirm; export first if you want a copy.
- **Reporting a problem:** bugs on [GitHub Issues](https://github.com/akutishevsky/nutrition-mcp/issues) (never include your password); security issues privately, as [SECURITY.md](SECURITY.md) describes.

## API Endpoints

| Endpoint                                      | Description                                                                                                                                |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /health`                                 | Health check                                                                                                                               |
| `GET /.well-known/oauth-authorization-server` | OAuth metadata discovery (root + `/mcp`-scoped variants)                                                                                   |
| `GET /.well-known/oauth-protected-resource`   | OAuth protected-resource metadata discovery (root + `/mcp`-scoped variants)                                                                |
| `POST /register`                              | Dynamic client registration (RFC 7591) — per-client, redirect URIs enforced                                                                |
| `GET /authorize`                              | OAuth authorization (shows login page)                                                                                                     |
| `POST /authorize/google`                      | Login-page form; redirects to Google's consent screen                                                                                      |
| `GET /auth/google/callback`                   | Google OAuth callback — exchanges the code, completes sign-in                                                                              |
| `POST /approve`                               | Login/register handler                                                                                                                     |
| `POST /token`                                 | Token exchange — client-authenticated, `redirect_uri` + PKCE verifier required                                                             |
| `GET /.well-known/security.txt`               | Security contact (RFC 9116); `Expires` rolls forward daily                                                                                 |
| `GET /security.txt`                           | 301 redirect to `/.well-known/security.txt`                                                                                                |
| `GET /favicon.ico`                            | Server icon                                                                                                                                |
| `GET /favicon.svg`                            | Site icon (SVG)                                                                                                                            |
| `GET /api/stats`                              | Landing-page totals (meals, calories, macros, timezones), aggregated only                                                                  |
| `GET /api/patreon-posts`                      | Recent Patreon posts for the landing page's Support section                                                                                |
| `GET /api/github-stars`                       | Cached GitHub star count for the site's GitHub buttons                                                                                     |
| `POST /api/v1/health-sync/start`              | Apple Health sync: start connecting from the shortcut (returns a connect link)                                                             |
| `GET /health-sync/connect/:id`                | Apple Health sync: opens the normal sign-in page for that connect request                                                                  |
| `GET /health-sync/callback`                   | Apple Health sync: sign-in callback; hands a claim code back to the shortcut                                                               |
| `POST /api/v1/health-sync/claim`              | Apple Health sync: exchange claim code + device secret for the sync token                                                                  |
| `GET /api/v1/health-sync/pending`             | Apple Health sync: closed-day totals to log (Bearer `nmhs_…` token)                                                                        |
| `POST /api/v1/health-sync/ack`                | Apple Health sync: record what the shortcut logged (Bearer token)                                                                          |
| `POST /api/v1/health-sync/revoke`             | Apple Health sync: disconnect (Bearer token)                                                                                               |
| `POST /api/v1/health-sync/activity`           | Activity shortcut: daily Active Energy totals (Bearer `nmhs_…` token)                                                                      |
| `GET /dashboard`, `GET /{locale}/dashboard`   | Web dashboard page; redirects to `/dashboard/login` when signed out                                                                        |
| `GET /dashboard/login`                        | Dashboard: starts sign-in through the normal `/authorize` page; `?return=wrapped` or `?return=partner` returns there instead               |
| `GET /dashboard/callback`                     | Dashboard: sign-in callback; sets the session cookie                                                                                       |
| `POST /dashboard/logout`                      | Dashboard: sign out (same-origin, CSRF token required)                                                                                     |
| `GET /dashboard/widget/:key`                  | Dashboard: the in-chat widget HTML, served for the dashboard's iframes                                                                     |
| `GET /api/dashboard/*`                        | Dashboard data (session cookie only, read-only JSON); the partner `POST`s below are the only writes under this path                        |
| `GET /wrapped`, `GET /{locale}/wrapped`       | Nutrition Wrapped: the yearly recap page (static; no analytics)                                                                            |
| `GET /wrapped.js`                             | Nutrition Wrapped: the page's client script                                                                                                |
| `GET /api/dashboard/wrapped?year=`            | Nutrition Wrapped: one year's stats, computed on request (session cookie, 10/min per user; `year` optional, current or previous year only) |
| `GET /partner`, `GET /{locale}/partner`       | Meal partner page: connect two accounts for meal planning (static; no analytics)                                                           |
| `GET /partner.js`                             | Meal partner: the page's client script                                                                                                     |
| `GET /api/dashboard/partner`                  | Meal partner: who the partner is and whether an invite is open (session cookie)                                                            |
| `POST /api/dashboard/partner/*`               | Meal partner: `invite`, `invite/cancel`, `preview`, `accept`, `rename`, `seen`, `disconnect` (session cookie, same-origin, CSRF token)     |
| `ALL /mcp`                                    | MCP endpoint (authenticated)                                                                                                               |

## Deploy

The project includes a `Dockerfile` for container-based deployment.

1. Push your repo to a hosting provider (e.g. DigitalOcean App Platform)
2. Set the environment variables listed above
3. The app auto-detects the Dockerfile and deploys on port `8080`
4. Point your domain to the deployed URL

### Behind your own proxy

Rate limits, sign-in limits and temporary bans are applied per client IP address. The server reads that address from the first of these request headers that is present:

1. `do-connecting-ip`, when it holds a single valid IP address (DigitalOcean App Platform adds it)
2. `x-forwarded-for`, first entry
3. `x-real-ip`

On App Platform there is nothing to set up. Behind any other proxy, have the proxy set **one** of these headers to the client's address and remove the other two from incoming requests. A header that your proxy passes through unchanged is written by the caller, who could then avoid the limits or get someone else's address banned. Check this when you upgrade, even if your proxy already sets `x-forwarded-for`: older versions ignored `do-connecting-ip`, and it now takes priority.

For example, in nginx, where an empty value removes the header:

```nginx
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For "";
proxy_set_header do-connecting-ip "";
```

If nginx is itself behind another proxy or a CDN, `$remote_addr` is that proxy's address, so restore the client's address first with nginx's `real_ip` module. With none of the three headers, all clients share one limit and one ban. Do not expose the server's port directly to the internet, because callers can then send any of these headers themselves.

### Prebuilt image

Each release is also published as a multi-arch (amd64/arm64) image to GitHub Packages, built from the same `Dockerfile` with `DEPERSONALIZE=1`, so `bun run depersonalize` (see [Making it yours](#0-get-the-code)) has already stripped the maintainer's analytics, links, contact address and domain:

```bash
docker run -p 8080:8080 --env-file .env \
    -e PUBLIC_BASE_URL=https://your-domain.example \
    ghcr.io/akutishevsky/nutrition-mcp:latest
```

The Supabase project, schema and environment variables are still yours to set up (steps 1 onwards above); the image does not apply migrations. `PUBLIC_BASE_URL` rewrites the `your-domain.com` placeholder in the served pages to your origin. Tags are the release version (`1.32.0`), its minor line (`1.32`) and `latest`.

What a prebuilt image cannot change, since the pages are generated at build time: the privacy policy and terms say `[YOUR NAME]` and `your@email.com` (and the terms `[YOUR DONATION PAGE]`) and still name Google Analytics and Microsoft Clarity, the Claude install button points at a `claude.ai/directory/your-listing` placeholder (add the server as a custom connector instead), and the favicon, icons and `og.png` are the project's own. To change those, build your own image from a fork as described in [Making it yours](#0-get-the-code).

## Support & security

- **Help, bugs, feature requests:** open a [GitHub issue](https://github.com/akutishevsky/nutrition-mcp/issues) or email anton@nutrition-mcp.com.
- **Security vulnerabilities:** do **not** open a public issue. Report privately via [GitHub private vulnerability reporting](https://github.com/akutishevsky/nutrition-mcp/security/advisories/new) or email anton@nutrition-mcp.com — see [SECURITY.md](SECURITY.md). Machine-readable contact: https://nutrition-mcp.com/.well-known/security.txt
- **Account deletion / your data:** the `delete_account` and `export_all_data` tools, or email the address above. See the [privacy policy](https://nutrition-mcp.com/privacy).

## Food data sources

Nutrition figures come from three places, and each nutrient value records which one it came from (the user, a label or barcode record, USDA, or an estimate). The in-chat widgets show that source as a tag beside each number, per meal and per ingredient, and the export carries it in `nutrient_sources`. A value is tagged USDA or Open Food Facts only when it matches that record for the amount logged; the server checks this, so a value cannot claim a source it does not match.

**USDA FoodData Central** (`search_foods`, `get_food_macros`) covers generic, unbranded foods from the Foundation, SR Legacy and Survey (FNDDS) data types, with values per 100 g scaled to the grams eaten and the portion sizes USDA lists. Its data is English-only, so search with English food names. A nutrient USDA does not record for a food is reported as not recorded and is never shown as zero. Requests send the search words (cleaned and up to 200 characters) or a FoodData Central id to USDA's API with this server's key, and no user identifier.

Suggested citation for FoodData Central, from [fdc.nal.usda.gov](https://fdc.nal.usda.gov/):

> U.S. Department of Agriculture, Agricultural Research Service, Beltsville Human Nutrition Research Center. FoodData Central. [Internet]. [cited 2026-10-10]. Available from https://fdc.nal.usda.gov/.

Nutrition MCP is not endorsed by the U.S. Department of Agriculture.

**Open Food Facts** (`lookup_barcode`) uses product data from [Open Food Facts](https://world.openfoodfacts.org) for packaged products, looked up by barcode. Product data © Open Food Facts contributors, available under the [Open Database License (ODbL)](https://opendatacommons.org/licenses/odbl/1-0/). Every lookup result names Open Food Facts and the licence.

Values with no record behind them are estimates, or come from a label the user shares.

## License

[MIT](LICENSE)
