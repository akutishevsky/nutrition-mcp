# CLAUDE.md

Guidance for AI coding agents working in this repository.

## Project Overview

`nutrition-mcp` is a remote MCP server for personal nutrition tracking built with **Bun + TypeScript**, Hono, Supabase, and MCP TypeScript SDK **v2** (`@modelcontextprotocol/server`, `@modelcontextprotocol/client`, Zod 4).

- Entry point: `src/index.ts`; MCP server factory: `src/mcp.ts` (tool registrations live in `src/mcp/tools/*.ts`, shared helpers in `src/mcp/*.ts`); 61 tools; Supabase data access: `src/db/*.ts` behind the `src/supabase.ts` barrel (keep importing `./supabase.js` so `mock.module` intercepts it).
- Merging to `main` auto-deploys to production (`https://nutrition-mcp.com/mcp`) and updates a listed server in Anthropic's connectors directory (`claude.ai/directory/nutrition-mcp`).

## Commands

- `bun run src/index.ts` — run the server (`bun --watch src/index.ts` for watch mode)
- `bun test` — run all tests (`bun test src/path/to/file.test.ts` for a single file)
- `bun run format` / `bun run format:check` — `bun fmt`, configured in `bunfig.toml` (4-space indentation; CI-gated)
- `bun run lint` — `bun lint`, configured in `bunfig.toml`; warnings fail too (CI-gated). Cognitive complexity is capped at 15 per function; older offenders are counted per file in `eslint-suppressions.json`. Simplify new code rather than raising a count, and run `bun run lint --prune-suppressions` after bringing an old function under the limit
- `bun run typecheck` — typecheck `src/` with `bun check` via `scripts/typecheck.ts` (CI-gated)
- `bun run gen:all` — regenerate `public/*.html` and `public/sitemap.xml` (CI runs this before tests)
- `bun run harness` — local MCP Apps widget host simulator (`scripts/widget-harness.ts`)
- `bun run dashboard:preview` — local web dashboard preview (`scripts/dashboard-preview.ts`)

## Bun Runtime Conventions

- Default to Bun (`bun`, `bun install`, `bun run`, `bunx`). Do not use Node equivalents or `dotenv` (Bun auto-loads `.env`).
- Prefer `Bun.serve()`, `Bun.file`, `Bun.$\`...\``, and `bun:test` (`import { test, expect } from "bun:test"`).

## Critical Invariants (Always Check Before Editing)

1. **Frozen `outputSchema`s**: Never add/remove/narrow fields on an already-deployed tool's `outputSchema` (`src/output-schemas.frozen.json` pins them). Put new widget-only data in `_meta` under a `nutrition-mcp.com/*` key (`src/widgets.ts`).
2. **Registered tool set (61 tools)**: Adding, renaming, or removing a `server.registerTool()` call (in `src/mcp/tools/*.ts`) requires updating `TOOLS` + English prose in `src/copy/tools.ts`, `src/copy/index.ts`, `src/copy/translations/*.json`, `README.md`, `public/llms.txt`, `src/mcp.test.ts` and `src/mcp/suites/*.ts`, `src/output-schemas.frozen.json` (regenerate command in `src/mcp/suites/protocol.ts`; it rewrites every tool's entry, so check that the diff touches only the tools you added, renamed or removed), its group in `src/mcp/tool-groups.ts` with the tool-group table pinned by `src/mcp/suites/tool-groups.ts`, and the directory listing, then running `bun run gen:all`.
3. **Claude directory rules**: Model-facing text (`description`, `title`, tool results, `SERVER_INSTRUCTIONS`) must describe, never direct; keep all 5 tool annotations accurate (`src/mcp/suites/protocol.ts` pins `destructiveHint` and `openWorldHint`).
4. **Apply DB migrations before deploying code**: `deleteAllUserData` and readers query new tables/columns immediately on boot (see Migrations below).
5. **Privacy-clean runtime logs**: `console.*` lines must never log user IDs, emails, tokens, codes, food text, or per-user paths. `src/log-privacy.test.ts` only pins part of this: it scans `console.log/warn/error/info` arguments in `src/` for user-id and email names, `user=` and `folder.name`, and checks the access log line, one meal-item error and the `[usda]` lines. Nothing scans for tokens or codes, so review those by hand. Use `ToolError` (`src/errors.ts`) for caller-facing errors.
6. **Version bumps**: Update `package.json`, `src/mcp.ts`, and `server.json` together (a `v*` tag publishes; see Release below).
7. **Master English copy + keyed translations**: English copy and types live in `src/copy/<name>.ts`; non-English translations live in `src/copy/translations/<locale>.json` as partial overlays merged onto English by key (`src/copy/merge.ts`). A missing object key falls back to English without failing `typecheck`, and a changed English string leaves the old translation in place. Arrays are replaced whole, so an item added to an English list stays missing from every locale that translates the list. When you change English copy, update every locale file or say in the PR which translations are owed. Some copy cannot be owed, because `src/site-copy.test.ts` checks it in every locale: among others, the structure and `lastUpdated` dates of the privacy policy and terms, and the tool counts. Update those in the same PR. Any other legal wording must be complete in every locale before `main`.

## Architecture Reference Docs

Read only the doc relevant to the subsystem you are modifying:

| Subsystem                                                                                           | Doc                                                                                        |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| MCP v2 endpoint, 61 tools, schemas, USDA, saved/planned meals, active calories, sleep, reads/errors | [docs/architecture/mcp-and-tools.md](docs/architecture/mcp-and-tools.md)                   |
| In-chat MCP Apps widgets (`public/widgets/src/`), `@include`/`@inlinets`/`@i18n`, bridge & CSP      | [docs/architecture/widgets.md](docs/architecture/widgets.md)                               |
| Bulk meal import, idempotency, data export & ZIP invariants                                         | [docs/architecture/import-export.md](docs/architecture/import-export.md)                   |
| OAuth 2.0, PKCE, session binding, token hashing, cleanup, `security.txt`, HSTS                      | [docs/architecture/oauth-and-security.md](docs/architecture/oauth-and-security.md)         |
| Apple Health sync & Apple Health activity sync                                                      | [docs/architecture/health-sync.md](docs/architecture/health-sync.md)                       |
| Web dashboard, public site generators, i18n copy & `depersonalize.ts`                               | [docs/architecture/web-dashboard-and-site.md](docs/architecture/web-dashboard-and-site.md) |
| Personal read API (`/api/v1/days`), personal keys                                                   | [docs/personal-read-api.md](docs/personal-read-api.md)                                     |
| Widget design language, shared CSS/JS partials                                                      | [public/widgets/STYLE_GUIDE.md](public/widgets/STYLE_GUIDE.md)                             |

## Branches, Migrations and Releases

Push migrations to a remote database, merge to `dev` or `main`, or push a tag only when the maintainer asks for that specific step. Otherwise prepare the PR and say what is pending.

- **Branches**: start from `dev` and open PRs against `dev`. `main` changes only through a `dev`-to-`main` PR, and merging it deploys production.
- **Migrations** (`supabase/migrations/`): apply to the dev database before merging to `dev`, and to production before merging to `main`. First check which Supabase project the CLI is linked to, then run `supabase db push --remote --dry-run` and read the list (CLI 3 targets the local database without `--remote`; older versions have no such flag). Say "apply before merging" and name the file in the PR body.
- **Release**:
    1. Bump the three version files (invariant 6) on `dev`.
    2. Apply pending migrations to production, then merge the `dev`-to-`main` PR.
    3. Tag the merge commit on `main` as `vX.Y.Z` and push the tag. It starts both `publish-mcp.yml` (MCP Registry) and `publish-image.yml` (Docker image).
    4. If tools changed, the maintainer edits the directory listing.

## Reviewing an Outside PR

1. Check the base is `dev`. Read the whole diff before running any of its code, especially `package.json`, `bun.lock`, `bunfig.toml` (it can preload code), `scripts/`, `.github/workflows/` and agent config (`CLAUDE.md`, `.claude/`).
2. Check the PR out in a separate worktree with no `.env` (Bun loads it automatically). Run `bun install --frozen-lockfile`, then the finishing command below, then walk the invariants above.
3. Look for: migrations; new user-data tables missing from `deleteAllUserData` (`src/db/account.ts`) or the export (`src/export.ts`); privacy-policy impact (`src/copy/legal.ts`); translation gaps; behaviour changes for users who did not opt in.
4. Draft the review for the maintainer. Do not post, approve or merge unless asked.

## Working Practices

- Batch independent file reads and searches in parallel rather than running sequential round-trips.
- Keep responses and edits concise; preserve existing comments and docstrings unrelated to your change.
- Check official docs before adding or bumping a dependency or relying on external API behaviour.
- Before finishing, run `bun run gen:all && bun run format:check && bun run lint && bun run typecheck && bun test`.
