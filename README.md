# Nutrition MCP

A remote MCP server for tracking what you eat by talking to Claude, ChatGPT or another MCP client: describe a meal or send a photo, and it is logged with calories, macros and other nutrients. It also tracks water, weight, body measurements, sleep and active calories, and shows your history, goals and trends in the chat and on a web dashboard.

[Help me pay for the servers on Patreon][patreon]

[patreon]: https://patreon.com/akutishevskyi

## Quick start

The server is hosted and ready to use. Connect your MCP client to:

```
https://nutrition-mcp.com/mcp
```

- **Claude:** open [Nutrition MCP in the Claude directory](https://claude.ai/directory/nutrition-mcp) and click **Connect**, or add the URL above as a custom connector under **Customize → Connectors**.
- **Other clients:** add the URL as a remote MCP server or connector.

On first connect, sign in with Google or enter an email and password and choose **Create account**. If you reconnect later, sign in the same way to keep your data. Trouble connecting? See [Troubleshooting](https://nutrition-mcp.com/tools#troubleshooting).

By connecting you agree to the [Terms of Service](https://nutrition-mcp.com/terms). The [Privacy Policy](https://nutrition-mcp.com/privacy) says how your data is handled.

Switching from another app? See [how it compares](https://nutrition-mcp.com/alternatives) and [how to import your history](docs/features.md#importing-your-history).

## Demo

[![Demo](https://img.youtube.com/vi/Y1EHbfimQ70/maxresdefault.jpg)](https://youtube.com/shorts/Y1EHbfimQ70)

Read the story behind it: [How I Replaced MyFitnessPal and Other Apps with a Single MCP Server](https://medium.com/@akutishevsky/how-i-replaced-myfitnesspal-and-other-apps-with-a-single-mcp-server-56ca5ec7d673)

## What it can do

- **Log meals** from text or a photo, as a whole or ingredient by ingredient.
- **Track nutrients:** calories, protein, carbs, fat, saturated and trans fat, fiber, total and added sugar, sodium and caffeine. Alcohol tracking is optional and off by default.
- **Look foods up** in USDA FoodData Central, or by barcode in Open Food Facts, and record where each value came from.
- **Save meals** you eat often and log them again by name.
- **Plan meals** ahead and confirm them when you eat them.
- **Track more than food:** water, weight, body measurements, sleep and active calories.
- **Set goals,** then review daily progress, trends, patterns and digests.
- **See cards in the chat** on clients that support MCP Apps, in the [language you set](https://nutrition-mcp.com/tools#set_language).
- **Import** a food diary from another app's CSV, and **export** everything stored about you as one ZIP.

The [tools page](https://nutrition-mcp.com/tools) lists every tool with example prompts. For models with a small context window, a URL parameter loads [a shorter tool list](docs/tool-groups.md).

## More than the chat

- **[Dashboard](https://nutrition-mcp.com/dashboard):** a read-only view of the same data in your browser ([details](docs/features.md#dashboard)).
- **[Wrapped](https://nutrition-mcp.com/wrapped):** a yearly recap of your log ([details](docs/features.md#wrapped)).
- **[Meal partner](https://nutrition-mcp.com/partner):** connect two accounts to plan meals together ([details](docs/features.md#meal-partner)).
- **[Apple Health](https://nutrition-mcp.com/apple-health):** two optional iPhone shortcuts that send your daily totals to Apple Health and bring your active calories back ([details](docs/features.md#apple-health)).

## Self-hosting

You need a [Supabase](https://supabase.com) project with email sign-in enabled, email confirmation turned off and this repository's schema applied ([steps](docs/self-hosting.md#supabase-setup)). Then run the prebuilt image:

```bash
docker run -p 8080:8080 --env-file .env \
    -e PUBLIC_BASE_URL=https://your-domain.example \
    ghcr.io/akutishevsky/nutrition-mcp:latest
```

The environment file must set:

- `SUPABASE_URL`: your Supabase project URL
- `SUPABASE_SECRET_KEY`: its service role key
- `OFF_USER_AGENT`: your app name and email, such as `my-nutrition (you@example.com)`; barcode lookups fail without it

The [self-hosting guide](docs/self-hosting.md) covers the database setup, all environment variables, Google sign-in, building from source and removing the maintainer's branding. If you run the server behind your own proxy, [set the client IP header](docs/self-hosting.md#behind-your-own-proxy), or the rate limits and bans can be bypassed or misdirected.

### Keeping the database on your own machine

Supabase can run in Docker on your own machine, with its CLI to try it out or self-hosted for long-term use. A bare Postgres or SQLite database is not enough. The steps are in the [self-hosting guide](docs/self-hosting.md#keeping-the-database-on-your-own-machine).

## Development

Built with [Bun](https://bun.com), Hono, the MCP TypeScript SDK v2, Zod 4 and Supabase.

```bash
bun install
cp .env.example .env   # fill in your credentials
bun run dev            # generates the public pages, then serves http://localhost:8080 with hot reload

bun run format:check && bun run lint && bun run typecheck && bun test
```

Hot reload does not regenerate the pages under `public/`; after editing their text or templates, run `bun run gen:all`. See [CONTRIBUTING.md](CONTRIBUTING.md) before you open a pull request.

## Documentation

- [Features in detail](docs/features.md) and [a shorter tool list](docs/tool-groups.md)
- [Self-hosting](docs/self-hosting.md), [Google sign-in](docs/google-auth-setup.md) and [Cloudflare hosting](docs/cloudflare-hosting.md)
- [HTTP API](docs/http-api.md)
- Build guides for the [Apple Health](docs/apple-health-shortcut.md) and [activity](docs/apple-health-activity-shortcut.md) shortcuts
- [Architecture notes](docs/architecture/), one file per subsystem

## Help and security

- **Help, bugs and feature requests:** open a [GitHub issue](https://github.com/akutishevsky/nutrition-mcp/issues) or email anton@nutrition-mcp.com.
- **Security vulnerabilities:** do **not** open a public issue. Report them privately as [SECURITY.md](SECURITY.md) describes.
- **Your data:** the `export_all_data` tool exports it and `delete_account` deletes it with your account, or email the address above.

## Food data sources

Each nutrient value records where it came from: you, a label or barcode record, USDA, or an estimate ([details](docs/features.md#where-nutrient-values-come-from)).

**USDA FoodData Central** covers generic foods. Suggested citation, from [fdc.nal.usda.gov](https://fdc.nal.usda.gov/):

> U.S. Department of Agriculture, Agricultural Research Service, Beltsville Human Nutrition Research Center. FoodData Central. [Internet]. [cited 2026-10-10]. Available from https://fdc.nal.usda.gov/.

Nutrition MCP is not endorsed by the U.S. Department of Agriculture.

**Open Food Facts** covers packaged products, looked up by barcode at [openfoodfacts.org](https://world.openfoodfacts.org). Product data © Open Food Facts contributors, available under the [Open Database License (ODbL)](https://opendatacommons.org/licenses/odbl/1-0/).

## License

[MIT](LICENSE)
