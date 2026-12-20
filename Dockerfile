# Pinned exactly: the server is compiled with Bun's ahead-of-time compiler, which
# is experimental, so a compiler upgrade must be a deliberate change here.
FROM oven/bun:1.5.0 AS base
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
# Compile the server to machine code (https://bun.com/docs/compiler/aot). It
# holds less memory than the JIT, which matters on the 512MB instance. Runs last
# so the embedded public/ is the final one. --asset is required:
# src/asset-version.ts resolves public/ from import.meta.dir, which is a virtual
# path inside the executable. Other readers use ./public and ./src relative to
# the working directory, so both must also stay in the image.
RUN bun compile ./src/index.ts --asset ./public --outfile ./server
USER bun
EXPOSE 8080
# To go back to the JIT: CMD ["bun", "--smol", "src/index.ts"]. Keep --smol
# there: it lowers the GC sawtooth peaks that risk an OOM on the 512MB instance.
# The compiled server showed no difference with it.
CMD ["./server"]
