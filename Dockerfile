FROM oven/bun:1 AS base
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
# App Platform hands build-time env vars to a Dockerfile build only as build
# args, so NOINDEX must be declared here for gen:all to see it and leave the
# analytics tags out of the dev deploy's pages. Unset means empty: prod keeps them.
ARG NOINDEX
# Same for the /apple-health install button: the iCloud link of the shortcut
# built for this deploy. Unset means the page says the link is coming.
ARG HEALTH_SYNC_SHORTCUT_URL
# And the optional activity shortcut's link (Nutrition MCP Activity).
ARG HEALTH_ACTIVITY_SHORTCUT_URL
RUN bun run gen:all
# The public image (.github/workflows/publish-image.yml) sets DEPERSONALIZE=1:
# scripts/depersonalize.ts then strips the maintainer's analytics, links,
# contact address and domain from the generated pages (the domain becomes a
# placeholder that PUBLIC_BASE_URL rewrites at runtime). Unset means empty:
# the production deploy keeps them.
ARG DEPERSONALIZE
RUN if [ -n "$DEPERSONALIZE" ]; then bun run depersonalize; fi
USER bun
EXPOSE 8080
# --smol runs Bun's GC more aggressively and grows the heap more slowly,
# keeping RSS low on the 512MB instance. The memory "climb" is GC sawtooth,
# not a leak (the heap is reclaimed without a restart); --smol lowers the
# sawtooth peaks to reduce OOM risk under bursts. CPU sits at ~2-5%, so the
# extra GC work is effectively free for this workload.
CMD ["bun", "--smol", "src/index.ts"]
