FROM node:22-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable

FROM base AS builder
WORKDIR /app
COPY . .
# Installs only this app's packages and the root tools (turbo), so the website and the other
# apps' dependencies are not installed, once per platform, under emulation.
RUN pnpm install --frozen-lockfile --filter "@gami/worker..." --filter "{.}"
RUN pnpm exec turbo build --filter=@gami/worker...
# Reinstalls from the lockfile with production packages only, so the image runs the exact
# versions CI tested. `pnpm deploy` is avoided because it can resolve newer versions.
RUN rm -rf node_modules apps/*/node_modules packages/*/node_modules apps/*/src packages/*/src && \
    pnpm install --frozen-lockfile --prod --filter "@gami/worker..."
# better-auth's optional peers (drizzle-kit, vitest) bring esbuild's native binary along. Nothing
# runs it in production (migrations use drizzle-orm), so it is left out of the image.
RUN rm -rf node_modules/.pnpm/esbuild@* node_modules/.pnpm/@esbuild+*

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

# Pull OS security fixes (e.g. Alpine busybox), then drop npm and corepack because the app runs
# with node alone and their bundled dependencies create unnecessary scanner findings.
RUN apk upgrade --no-cache && \
    rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack

RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 nodejs

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/apps/worker ./apps/worker

USER nodejs

CMD ["node", "apps/worker/dist/index.js"]
