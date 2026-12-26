# Contributing

Thanks for helping. This is a live service run by one maintainer, so small, focused pull requests are the easiest to review and merge.

## Before you start

- For a bigger feature, a new tool or a database change, [open an issue](https://github.com/akutishevsky/nutrition-mcp/issues) first so we can agree on the approach.
- Do not report security problems in issues or pull requests. Follow [SECURITY.md](SECURITY.md).

## Setup

You need [Bun](https://bun.sh). Fork the repository, branch from `dev`, then run:

```bash
bun install
bun run gen:all
```

`gen:all` builds the pages under `public/` that some tests read. The tests need no database or credentials: they use stubs in place of Supabase. To run the server itself you need a Supabase project; see the [README](README.md).

## Checks

CI runs these on every pull request. Run them before you push:

```bash
bun run gen:all && bun run format:check && bun run lint && bun run typecheck && bun test
```

`bun run format` fixes formatting, and `bun run lint --fix` fixes some lint problems. Functions may have a cognitive complexity of at most 15; `eslint-suppressions.json` counts the older ones that are over it. If you bring one under the limit, run `bun run lint --prune-suppressions` to lower the count.

## Pull requests

- Open the pull request against `dev`, not `main`. Merging to `main` deploys to production.
- Keep it to one concern. Send unrelated fixes separately.
- Say what changes for existing users, and how you tested it.
- **Migrations:** give the file in `supabase/migrations/` a timestamp newer than the latest one on `dev`, and mention it in the description. The maintainer applies it before merging.
- **Translations:** English copy is in `src/copy/*.ts` and the other languages are in `src/copy/translations/*.json`. Missing keys fall back to English, but lists do not merge: add new list items to every language file that has the list. Update the languages you can, and list what is still owed. Some copy is checked in every language and fails the tests if it is missing, including the privacy policy, the terms and the tool counts. If you cannot translate that part, say so in the pull request and the maintainer will help.
- **Tool output schemas:** the `outputSchema` of a released tool is frozen, because clients cache it. Do not edit its entry in `src/output-schemas.frozen.json` to make a test pass.

## More detail

[CLAUDE.md](CLAUDE.md) lists the project's rules and applies to people as well as coding agents. [docs/architecture](docs/architecture) explains each subsystem.
