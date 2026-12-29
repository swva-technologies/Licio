# SPDX-License-Identifier: AGPL-3.0-or-later
#
# The two images of a Licio deployment, built from the repository root:
#   docker build -f deploy/Dockerfile --target api .
#   docker build -f deploy/Dockerfile --target web --build-arg APP_ORIGIN=https://… .
# `deploy/compose.yml` builds both.  The Node major is the one in `.nvmrc`
# (scripts/deploy-stack.test.ts).

FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS base
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN corepack enable && corepack install

# Every dependency, for building.  Install scripts never run (CLAUDE.md).
FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile --ignore-scripts
# The site address is part of the web build: wallet sign-in checks it.
ARG APP_ORIGIN
RUN test -n "$APP_ORIGIN" || { echo 'APP_ORIGIN is required, e.g. https://licio.example' >&2; exit 1; }
RUN VITE_APP_URL="$APP_ORIGIN" pnpm build \
  && pnpm check:csp-parity --require-build \
  && pnpm exec tsx scripts/generate-edge-headers.ts /security-headers.caddy

# Production dependencies of the API, from the same lockfile.
FROM base AS api-deps
COPY apps/api/package.json apps/api/
COPY packages packages
RUN pnpm install --frozen-lockfile --ignore-scripts --prod --filter 'api...'

FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS api
ENV NODE_ENV=production
WORKDIR /app/apps/api
COPY --from=api-deps /app /app
COPY --from=build /app/packages /tmp/packages
# Only the compiled output joins the sources that `api-deps` already has.
RUN for dist in /tmp/packages/*/dist; do \
      cp -r "$dist" "/app/packages/$(basename "$(dirname "$dist")")/"; \
    done && rm -rf /tmp/packages
COPY --from=build /app/apps/api/dist dist
# The page that a story's address answers with (src/lib/story-preview.ts).
COPY --from=build /app/apps/web/dist/index.html /app/apps/web/dist/index.html
USER node
EXPOSE 3001
HEALTHCHECK --interval=10s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3001) + '/health/ready').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "--conditions=licio-dist", "dist/index.js"]

FROM caddy:2-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0 AS web
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /security-headers.caddy /etc/caddy/security-headers.caddy
COPY --from=build /app/apps/web/dist /srv
# Certificates live in /data; the volumes take this owner when first created.
RUN adduser -D -H -u 1000 licio && mkdir -p /data /config && chown -R licio /data /config
USER licio
EXPOSE 80 443 443/udp
