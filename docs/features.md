# Features in detail

Every tool, with its parameters and an example prompt, is on the [tools page](https://nutrition-mcp.com/tools). This page covers the rest. One limit is not listed there: `get_weight_by_date_range` covers up to 366 days per call.

## MCP resources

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

## Optional weekly calorie adjustments

Previews are off by default. With a calorie goal in place, you can ask for weekly previews and choose a minimum calorie goal, a maximum daily reduction (up to 125 kcal) and the day your week starts. Monday is the initial default. Changing the limits keeps your previous week start unless you choose a new one.

Today's summary can offer a plan when you are **at least 100 kcal over** after adjustments and activity credit, and the remaining days can accommodate **at least 100 kcal in total**. For example, 2,400 logged against 2,000 plus 300 credited qualifies if the weekly balance permits it. Friday, Saturday and Sunday could change by 34, 33 and 33 kcal respectively. Each keeps its own starting goal. If the week is only 1 kcal over, no plan is offered.

- **Keep goals** hides this offer for the local day and preserves any saved plan. Preview and Cancel save nothing.
- The preview lists earlier days left out because records are missing. Today's records must be complete. Check the included days, choose dates and amounts, then confirm explicitly. Only **Split evenly** redistributes edited values.
- Changes in meals or activity can invalidate a preview. A new summary shows the current numbers and any saved plan. A replacement requires confirmation. **Undo plan** removes only future adjustments. Nothing carries over to next week.
- `get_nutrition_goals` lists active dated goals alongside recurring goals. Text clients can use the standalone `rebalance` operations on `set_nutrition_goals` described in the [tool architecture](architecture/mcp-and-tools.md#weekly-calorie-adjustments).

## Dashboard

The same data is also on a web dashboard at [nutrition-mcp.com/dashboard](https://nutrition-mcp.com/dashboard) (and `/{locale}/dashboard` in the other site languages). Sign in with the account your AI app uses, through the same sign-in page; there is no separate account. It has four tabs — **Today**, **History** (a calendar and search over meals and saved meals), **Trends** and **Body** (weight and measurements) — and the cards are the in-chat widgets, fed by the same tools. It refreshes itself every minute while the tab is visible. Every other page of the site links to it from the header (next to **Connect**) and the phone menu, and the landing page points to it from the examples section.

- **Logs are read-only:** no log or goal can be added, changed or deleted from the dashboard; those changes still go through your AI app. Reading data there does not count as a tool call, so it adds no telemetry rows.
- **API keys:** the **API** button in the header (or the phone menu) opens a reference for the personal read API and lets you create and revoke up to five personal keys, so an app of your own can read your daily totals. See [personal-read-api.md](personal-read-api.md).
- **Session:** a strictly necessary `__Host-nm_dash` cookie holding a random value, stored on the server only as a hash. A session ends after 7 days without use, 30 days after sign-in at the latest, or at once on **Sign out**; deleting your account ends it too. Each session is a `dashboard_session` row in `connections.csv`.
- **No analytics:** the dashboard pages load no analytics and show no cookie banner, and they are not indexed by search engines.

## Wrapped

A yearly recap of your log at [nutrition-mcp.com/wrapped](https://nutrition-mcp.com/wrapped) (and `/{locale}/wrapped`), behind the same sign-in as the dashboard. In December it covers the current year so far; from January to November, the year before. The page has no year switcher; a `?year=` in the link is honoured only for the current or the previous year (in your timezone), any other value falls back to that default year, and signing in from the page returns to `/wrapped` without it. The figures are computed from your logs on each request and never stored, and the recap needs at least 14 logged days. The shareable PNG card is drawn in your browser and never uploaded; sharing it goes through your device's own share dialog, or it is downloaded, as you choose. The page is read-only and loads no analytics, signed in or not. From December 1 to January 15 a sticker on the landing page links to it.

## Meal partner

Two people can connect their accounts at [nutrition-mcp.com/partner](https://nutrition-mcp.com/partner) (and `/{locale}/partner`), one partner at a time. One signs in and creates an invite link, which works once and for 24 hours; the other opens it, signs in to their own account and accepts. Each then sees the other's planned meals and their calorie, protein, carbs and fat goals, and can add planned meals to the other's plan from chat. Logged meals, notes, weight and everything else stay private, and only the owner of a plan can log it as eaten. Either person can disconnect on the same page at any time, which ends it for both; meals already planned stay. Apart from signing out, this is the only place on the site that changes anything in your account.

## Importing your history

Say "import my meals" and an importer opens in the chat, where you pick the CSV you exported from your old app, map its columns, and check what will be added before anything is saved. Exports from MyFitnessPal, Cronometer, Lose It! and MacroFactor are recognised automatically; any other CSV works by mapping its columns yourself. In clients that can't show in-chat panels, paste the export instead and the AI imports it for you. If your export has an alcohol column and you want it kept, turn alcohol tracking on before importing — the importer skips that column while tracking is off, and re-importing the same file later won't backfill it.

## Your data

`export_all_data` returns everything stored about the account as one ZIP, behind a link that expires after 60 minutes. Each export replaces the last. The ZIP holds:

- `meals.csv` and `meal_items.csv` — every meal and its ingredients, with the source of each nutrient value. `meals.csv` uses the importer's column names, so it can be imported again.
- `saved_meals.csv` and `saved_meal_items.csv` — saved meals and their ingredients.
- `planned_meals.csv` and `planned_meal_items.csv` — the meal plan: meals planned ahead and not yet logged, and their ingredients.
- `partner.csv` — the connection to a meal-planning partner or an open invite, if there is one, and which logged meals carry a partner's text.
- `water.csv`, `active_calories.csv`, `sleep.csv`, `weight.csv` and `body_measurements.csv` — every entry.
- `goals.csv` and `goals_history.csv` — current targets and limits, and how they changed. If you use weekly calorie adjustments, `goals.csv` also carries your limits and the dated reductions.
- `profile.csv` and `account.csv` — settings and account details.
- `telemetry.csv` — the tool-call log kept for the account.
- `connections.csv` — the apps connected to the account, including the Apple Health sync link and each signed-in dashboard session.
- `personal_api_keys.csv` — names, permissions and timestamps for personal API keys, without secrets.
- `health_sync.csv` — the days sent to Apple Health in the last 8 days.
- `README.txt` — the timezone the timestamps are written in, which columns are in milligrams, and which files can be imported.

Every timestamp has a `timezone` column next to it, and each file has its header even when it has no rows.

## Where nutrient values come from

Nutrition figures come from three places, and each nutrient value records which one it came from (the user, a label or barcode record, USDA, or an estimate). The in-chat widgets show that source as a tag beside each number, per meal and per ingredient, and the export carries it in `nutrient_sources`. A value is tagged USDA or Open Food Facts only when it matches that record for the amount logged; the server checks this, so a value cannot claim a source it does not match.

**USDA FoodData Central** (`search_foods`, `get_food_macros`) covers generic, unbranded foods from the Foundation, SR Legacy and Survey (FNDDS) data types, with values per 100 g scaled to the grams eaten and the portion sizes USDA lists. Its data is English-only, so search with English food names. A nutrient USDA does not record for a food is reported as not recorded and is never shown as zero. Requests send the search words (cleaned and up to 200 characters) or a FoodData Central id to USDA's API with this server's key, and no user identifier.

**Open Food Facts** (`lookup_barcode`) uses product data from [Open Food Facts](https://world.openfoodfacts.org) for packaged products, looked up by barcode. Every lookup result names Open Food Facts and the licence.

Values with no record behind them are estimates, or come from a label the user shares.

The citation, licence and disclaimer are in the README under [Food data sources](../README.md#food-data-sources).

## Apple Health

The setup guide, with install links, automations and everyday use, is at [nutrition-mcp.com/apple-health](https://nutrition-mcp.com/apple-health). How each shortcut is built is in [apple-health-shortcut.md](apple-health-shortcut.md) and [apple-health-activity-shortcut.md](apple-health-activity-shortcut.md). A few details the guide leaves out:

- **No new tool.** There is no app to install and no extra MCP tool: your AI app keeps doing the logging, and **Nutrition MCP Health** only reads finished days from the server.
- **What is not sent.** Besides alcohol, neither sodium, saturated and trans fat nor sugar is sent to Apple Health.
- **Connecting.** Only the iPhone that started a connect link can finish it.
- **In your export.** The **Nutrition MCP Health** connection is a `health_sync` row in `connections.csv`, and what it sent in the last 8 days is in `health_sync.csv`. The **Nutrition MCP Activity** connection is a `health_activity_sync` row in `connections.csv`, and the days it sent are rows with `source` `apple_health` in `active_calories.csv`.
- **Nothing is ever removed from Apple Health,** even when you disconnect or delete your account. That data is on your iPhone.
