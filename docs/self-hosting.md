# Self-hosting

Run your own copy of the server from source or from the [prebuilt image](#prebuilt-image). Either way you need a Supabase project (or [your own Supabase](#keeping-the-database-on-your-own-machine)), its schema and the [environment variables](#environment-variables).

For Cloudflare hosting options and an independent Workers reference, see
[Cloudflare hosting and email authentication](cloudflare-hosting.md). The guide
distinguishes running this Bun/Supabase application in a container from adapting a
smaller feature set to Workers and D1.

## Get the code

```bash
git clone https://github.com/akutishevsky/nutrition-mcp.git
cd nutrition-mcp
bun install
cp .env.example .env   # fill in real values as you go through the steps below
```

Requires Bun 1.x. The Dockerfile pins `oven/bun:1.5.0`, because it compiles the server with Bun's experimental ahead-of-time compiler.

Once Supabase and the environment variables are set up, start the server from source with `bun run dev`: it generates the public pages, then serves `http://localhost:8080` with hot reload. Without hot reload, use `bun run gen:all && bun run start`. `bun run gen:all` on its own regenerates the pages without starting the server.

## Making it yours

The public site includes the maintainer's personal bits — Google Analytics, Microsoft Clarity, Patreon/GitHub/contact links, and the `nutrition-mcp.com` domain. Run `bun run gen:all` to produce the public pages, then `bun run depersonalize` to strip the personal bits in one pass (the consent-gated analytics snippet, the consent banner and the footer "Cookie settings" button, plus the analytics CSP hosts, the Support/Contact sections, social links, and the domain → a `your-domain.com` placeholder). Use `bun run depersonalize --dry` to preview without writing. Afterwards, swap in your own `public/og.png`, `favicon.ico`, `favicon.svg`, `apple-touch-icon.png`, `icon-192.png` and `icon-512.png`, replace the domain placeholder with your real domain, and rewrite the analytics paragraphs of the privacy policy and terms (`src/copy/legal.ts`, with translations in `src/copy/translations/<locale>.json`), which still name both services. Its edits to the generated pages are undone by `bun run gen:all` — to regenerate, first change the sources it reads from (in `scripts/site-partials.ts`, either your own `GA_MEASUREMENT_ID` / `CLARITY_PROJECT_ID`, which `analyticsHead()` loads only after a visitor accepts the consent banner, or `ANALYTICS_ENABLED` set to false to drop the snippet, banner and button altogether; `SITE` in `src/routes.ts`), then run it again. This script only touches the generated files under `public/`, the import widget's support address, `src/index.ts` and the security.txt contact in `src/security-txt.ts` (blanked, so `/.well-known/security.txt` answers 404 until you set your own) — it doesn't touch `README.md` or `SECURITY.md`, so if you're publishing your own fork, rewrite `SECURITY.md` for your deployment and also edit or remove the Patreon line near the top of `README.md` and the Medium link in its [Demo](../README.md#demo) section.

The generated pages under `public/` are not tracked in git and are regenerated on every Docker build, so changes made to them locally, including by `bun run depersonalize`, do not reach a Docker deploy. Set the Docker build argument `DEPERSONALIZE=1` to run `depersonalize` during the build.

## Supabase setup

These steps use a hosted Supabase project. To run the database yourself, see [Keeping the database on your own machine](#keeping-the-database-on-your-own-machine).

1. Create a [Supabase](https://supabase.com) project.
2. Enable **Email Auth** (Authentication → Providers → Email) and disable email confirmation.
3. Apply the schema. The full schema lives in [`supabase/migrations/`](../supabase/migrations/). With the [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started):

    ```bash
    supabase link --project-ref <your-project-ref>
    supabase db push --remote   # on CLI versions before 3, leave out --remote
    ```

    This creates every table, index, RLS policy, and foreign key the app needs. No local Postgres is involved — migrations run against your hosted project.

4. Copy the **service role key** from Project Settings → API and use it as `SUPABASE_SECRET_KEY`.

## Environment variables

| Variable                       | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SUPABASE_URL`                 | Your Supabase project URL                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `SUPABASE_SECRET_KEY`          | Supabase service role key (bypasses RLS)                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `OAUTH_CLIENT_ID`              | _(optional, legacy)_ ID of the pre-registration static OAuth client. Clients now register themselves via `POST /register`; this only keeps older connections working until the legacy client is retired                                                                                                                                                                                                                                                               |
| `OAUTH_CLIENT_SECRET`          | _(optional, legacy)_ Secret of the legacy static OAuth client                                                                                                                                                                                                                                                                                                                                                                                                         |
| `ALLOWED_ORIGINS`              | _(optional)_ Comma-separated list of extra browser origins allowed to call `/mcp` via CORS — `localhost`/`127.0.0.1` on any port are always allowed regardless                                                                                                                                                                                                                                                                                                        |
| `CIMD_ENABLED`                 | _(optional)_ Lets an AI app sign in with the URL of its [client ID metadata document](https://modelcontextprotocol.io/specification/latest/basic/authorization/client-registration) instead of registering. `true` advertises and accepts it; `accept` accepts it without advertising, which is how to roll back once apps have connected this way; anything else or unset turns it off. When on, the server makes an outbound HTTPS request to the URL the app names |
| `GOOGLE_CLIENT_ID`             | _(optional)_ Google OAuth client ID for "Sign in with Google"                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GOOGLE_CLIENT_SECRET`         | _(optional)_ Google OAuth client secret                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `OFF_USER_AGENT`               | Open Food Facts User-Agent for barcode lookups, in the form `AppName (email)`                                                                                                                                                                                                                                                                                                                                                                                         |
| `USDA_API_KEY`                 | _(optional)_ USDA FoodData Central API key for `search_foods` and `get_food_macros`; without it those tools report that USDA data is not configured                                                                                                                                                                                                                                                                                                                   |
| `PATREON_CLIENT_ID`            | _(optional)_ Patreon OAuth client ID, for showing recent posts on the landing page's Support section                                                                                                                                                                                                                                                                                                                                                                  |
| `PATREON_CLIENT_SECRET`        | _(optional)_ Patreon OAuth client secret                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `PATREON_CAMPAIGN_ID`          | _(optional)_ Patreon campaign ID to fetch posts from                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `PATREON_ACCESS_TOKEN`         | _(optional)_ Creator's Access Token from Patreon's client management page — one-time bootstrap seed, see below                                                                                                                                                                                                                                                                                                                                                        |
| `PATREON_REFRESH_TOKEN`        | _(optional)_ Creator's Refresh Token from the same page — one-time bootstrap seed, see below                                                                                                                                                                                                                                                                                                                                                                          |
| `PUBLIC_BASE_URL`              | _(optional)_ Public origin (e.g. `https://your-domain.example`) that the Apple Health shortcut is pointed at and that the AI names for the meal partner page. Set it on any deploy that is not `nutrition-mcp.com`; without it, a phone paired on that deploy is sent to the production site                                                                                                                                                                          |
| `HEALTH_SYNC_SHORTCUT_URL`     | _(optional, build time)_ `https://www.icloud.com/shortcuts/…` link to the published **Nutrition MCP Health** shortcut, shown as the install button on `/apple-health`. A Dockerfile build argument like `NOINDEX`; unset, the page says the shortcut is coming soon                                                                                                                                                                                                   |
| `HEALTH_ACTIVITY_SHORTCUT_URL` | _(optional, build time)_ The same for the **Nutrition MCP Activity** shortcut, which sends Active Energy from Apple Health to the server: its `https://www.icloud.com/shortcuts/…` link, shown as that shortcut's install button on `/apple-health`. Also a Dockerfile build argument; unset or not an iCloud shortcut link, the page says the shortcut is coming soon                                                                                                |
| `PORT`                         | Server port (default: `8080`)                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `WIDGET_ENGLISH_ONLY`          | _(optional)_ `1` leaves the non-English translations out of the widget cards, which makes them smaller. Any other value keeps every language                                                                                                                                                                                                                                                                                                                          |
| `NOINDEX`                      | _(optional)_ Any non-empty value sends `X-Robots-Tag: noindex, nofollow` on every response and leaves Google Analytics, Clarity and the consent banner (with its footer "Cookie settings" button) out of the generated pages, for a dev or staging deploy. Must be set at build time too, since the pages are generated during the build                                                                                                                              |
| `ADDED_SUGAR_REQUIRED_FROM`    | _(optional)_ ISO-8601 instant (a date, or a date-time with an offset) from which `log_meal` / `update_meal` refuse a `sugar_g` given without `added_sugar_g`. Unset, empty or unparseable leaves the rule off. Set it well after the deploy that first advertised `added_sugar_g`: hosts cache the tool list for days, and a client on an older list cannot send the field                                                                                            |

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

## Google sign-in (optional)

Email/password works out of the box. To also offer **"Continue with Google"**,
follow [google-auth-setup.md](google-auth-setup.md) to create a
Google OAuth client, enable the Google provider in Supabase, and set
`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`. This adds the `POST /authorize/google`
and `GET /auth/google/callback` routes — see the [HTTP API](http-api.md).

## Apple Health shortcuts (optional)

The published shortcuts connect to `nutrition-mcp.com`, so a server of your own needs its own copies. Set `PUBLIC_BASE_URL`, build the shortcuts with [apple-health-shortcut.md](apple-health-shortcut.md) and [apple-health-activity-shortcut.md](apple-health-activity-shortcut.md), and set their iCloud links as `HEALTH_SYNC_SHORTCUT_URL` and `HEALTH_ACTIVITY_SHORTCUT_URL` at build time.

## Keeping the database on your own machine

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

## Deploy

The project includes a `Dockerfile` for container-based deployment.

1. Push your repo to a hosting provider (e.g. DigitalOcean App Platform)
2. Set the environment variables from [the table above](#environment-variables)
3. For your own copy of the site, set the build argument `DEPERSONALIZE=1`, or the built pages carry the maintainer's analytics, links and domain (see [Making it yours](#making-it-yours)). App Platform passes build-time environment variables as build arguments
4. The app auto-detects the Dockerfile and deploys on port `8080`
5. Point your domain to the deployed URL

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

## Prebuilt image

Each release is also published as a multi-arch (amd64/arm64) image to GitHub Packages, built from the same `Dockerfile` with `DEPERSONALIZE=1`, so `bun run depersonalize` (see [Making it yours](#making-it-yours)) has already stripped the maintainer's analytics, links, contact address and domain:

```bash
docker run -p 8080:8080 --env-file .env \
    -e PUBLIC_BASE_URL=https://your-domain.example \
    ghcr.io/akutishevsky/nutrition-mcp:latest
```

The Supabase project, schema and environment variables are still yours to set up as described above; the image does not apply migrations. `PUBLIC_BASE_URL` rewrites the `your-domain.com` placeholder in the served pages to your origin. Tags are the release version (`1.32.0`), its minor line (`1.32`) and `latest`.

What a prebuilt image cannot change, since the pages are generated at build time: the privacy policy and terms say `[YOUR NAME]` and `your@email.com` (and the terms `[YOUR DONATION PAGE]`) and still name Google Analytics and Microsoft Clarity, the Claude install button points at a `claude.ai/directory/your-listing` placeholder (add the server as a custom connector instead), and the favicon, icons and `og.png` are the project's own. To change those, build your own image from a fork as described in [Making it yours](#making-it-yours).
