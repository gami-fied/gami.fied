# Changelog

All notable changes to Gami.Fied are recorded here. Versions follow
[Semantic Versioning](https://semver.org), and the public API is the `/v1` routes described in
[`docs/openapi.json`](docs/openapi.json).

## [1.3.5] - 2026-12-23

Emergency zero-migration security, data integrity, disaster recovery, CI/CD supply-chain, and `@gami.fied/sdk` hardening release. No breaking changes and no database migrations.

### Run it

```bash
curl -LO https://github.com/gami-fied/gami.fied/releases/download/v1.3.5/docker-compose.yml
curl -LO https://github.com/gami-fied/gami.fied/releases/download/v1.3.5/env.example
cp env.example .env
```

Generate the five required secrets with `pnpm init-env` (or fill them in `.env` manually), then run `docker compose up -d`. Images are published natively for `linux/amd64` and `linux/arm64`.

### Packages

- `@gami.fied/sdk`, `@gami.fied/react` and `@gami.fied/elements` 1.3.5: `@gami.fied/sdk` preserves `error.code` and nested `error.details` across non-2xx responses (including `409`), forwards `idempotencyKey` on `store.redeem()`, `mechanics.openBox()`, `me.redeem()`, and `me.openBox()`, exposes optional `signal?: AbortSignal` on public resource methods, removes Node 19+/20+-only APIs for Node 18 compatibility, URL-encodes dynamic path segments across resources, cleans up SSE backoff timers / non-2xx bodies / split `\r\n` chunks, and adds `events.track({ wait: true })` and `events.trackBatch()` (`AUD-929`). `@gami.fied/react` and `@gami.fied/elements` stay version-aligned with the server.

### Security

- Routed `DiscordIntegrationProvider` through `fetchWithSsrfProtection` (`redirect: 'manual'`, 10s timeout), stopped echoing non-2xx upstream response bodies, stripped untrusted reserved keys from `config` on `POST`, and validated webhook URLs on both `POST` and `PATCH` integration routes (`AUD-901`).
- Removed plaintext `password` updates from `PUT /api/user/profile` and added a dedicated **Change Password** card in the dashboard using Better Auth's `authClient.changePassword` (`AUD-902`).
- Required cryptographic HMAC-SHA256 verification of Better Auth session cookies in `ipRateLimitHook` so forged or unsigned cookies fall back to IP rate limiting instead of bypassing limits or flooding Redis (`AUD-903`).
- Validated `projectIds` ownership against the invitation's organization when creating organization invitations and re-verified ownership inside the accept transaction to prevent cross-tenant escalation (`AUD-904`).
- Verified connector signatures before charging project/org rate limits, capped batch sizes and per-event payloads, and charged weighted rate-limit tokens for Segment/RudderStack batches (`AUD-905`).
- Blocked `/api` ↔ `/v1` path traversal (`..`, `%2e%2e`) in dashboard proxy routes, stripped hop-by-hop headers, and enforced bounded request body size limits (`AUD-906`).
- Hardened CI/CD supply chain: tightened Trivy image scans in `ci.yml` and `release.yml` to `HIGH,CRITICAL` (`ignore-unfixed: true`) with SARIF uploads and fork-safe Code Scanning permissions, moved workflow expressions in `website.yml` into `env:` (removing raw string interpolation), and switched `release.yml` npm OIDC publishing to `node-version: 24` natively without an unverified global `npm install` (`AUD-908`).

### Fixed

- Replaced single-runner QEMU multi-arch builds in `release.yml` with native per-architecture `ubuntu-latest` (`linux/amd64`) and `ubuntu-24.04-arm` (`linux/arm64`) image builds pushed by digest and merged via `docker buildx imagetools create`, eliminating QEMU `SIGILL` crashes while preserving tags, labels, provenance, SBOMs, and Docker Hub mirroring (`AUD-908`).
- Included `userId` in achievement tier bonus XP idempotency keys (`ach-tier:<achievementId>:<userId>:<tier>`) so every player unlocking Tier 2+ receives bonus XP while retries remain idempotent (`AUD-910`).
- Normalized unmatched HTTP route metrics to `__unmatched__`, stripped query strings and hash fragments, normalized HTTP methods, and capped `httpRouteStats` at 200 entries with an `OTHER __other__` overflow bucket to eliminate unbounded 404 memory growth, Prometheus cardinality explosion, and query-string secret leakage (`AUD-911`).
- Deleted `rewards`, `loot_boxes`, `season_passes`, and `cosmetics` (which reference `currencies.id` with `ON DELETE RESTRICT`) inside atomic `db.transaction(...)` blocks before deleting projects (`DELETE /api/projects/:id`), organizations (`DELETE /api/organizations/:id`), and expired demos (`deleteExpiredDemos()`) (`AUD-912`).
- Fixed root `backup:*` and `org:*` npm scripts to run via `@gami/api`'s installed `tsx` with no lockfile changes, resolved relative paths from `INIT_CWD`, closed DB pools cleanly in `finally`, replaced the no-op `scripts/org-data-cli.ts` stub with real export/import service calls, added fresh-DB `pnpm backup:restore --file <path>` support (with encryption auto-detection, optional `--sha256`, `--partial`, and `--no-safety-backup`), and updated `docs/disaster-recovery.md` to match (`AUD-913`).
- Fixed `@gami.fied/sdk` `409`/non-2xx `error.code` and nested `error.details` preservation, `idempotencyKey` forwarding on `redeem()`/`openBox()`, public `AbortSignal` support, Node 18 compatibility (`AbortSignal.any` and `URLSearchParams.size` removed), `encodeURIComponent()` on dynamic path segments, SSE backoff timer/body/split-`\r\n` cleanup, and `events.track({ wait })` / `events.trackBatch()` helpers (`AUD-929`).

### Upgrading from 1.3.4

Pull the `v1.3.5` images (or set `GAMI_VERSION=1.3.5`) and run `docker compose up -d`. This is a drop-in upgrade with zero database migrations and no `.env` changes required.

## [1.3.4] - 2026-12-15

Self-hosting scaling and one-command secret setup, QuickStart and Analytics quality-of-life improvements, warm-paper light-theme parity across the dashboard and website, a modularized `RulesView` on TanStack Query, engine edge-case fixes, and a comprehensive unit, headless Chromium browser, and Docker E2E testing safety net. There are no breaking changes and no database migrations.

### Run it

```bash
curl -LO https://github.com/gami-fied/gami.fied/releases/download/v1.3.4/docker-compose.yml
curl -LO https://github.com/gami-fied/gami.fied/releases/download/v1.3.4/env.example
cp env.example .env
```

Generate the five required secrets with `pnpm init-env` (or fill them in `.env` manually), then run `docker compose up -d`. Images are published for `linux/amd64` and `linux/arm64`.

### Packages

- `@gami.fied/sdk`, `@gami.fied/react` and `@gami.fied/elements` 1.3.4: `@gami.fied/react` adds real headless Chromium + `axe-core` browser tests; runtime packages stay version-aligned with the server.

### Added

- Added a one-command `.env` secret bootstrapper (`scripts/init-env.mjs` / `pnpm init-env`) that populates empty required secrets (`POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `BETTER_AUTH_SECRET`, `ENCRYPTION_MASTER_KEY`, `PLATFORM_BOOTSTRAP_SECRET`) using `crypto.randomBytes(32).toString('hex')` without overwriting configured values, sets `0600` permissions, and supports `--dry-run` and `--output`.
- Added a Docker `healthcheck` to the `worker` service (backed by `/tmp/worker-healthy` heartbeats), a shared `json-file` log rotation anchor (`max-size: 10m`, `max-file: 5`), and per-service `mem_limit` caps in `docker-compose.yml`.
- Added deterministic unit test suites for `@gami/rewards` (FIFO wallet lots, expiry warnings, XP, achievements, prizes, journeys, referrals) and `@gami/ui` (controls, dropdown, rule builders), expanded `apps/worker` unit tests (`processor`, `outbox-poller`, `streak-processor`, `maintenance`, `lifecycle`, `xp-policy`, `abuse`, `mechanics`), added Testing Library component and hook tests in `apps/dashboard`, added headless Chromium + `axe-core` browser tests for `@gami.fied/react`, and added a mutating CRUD Playwright E2E suite (`apps/dashboard/scripts/e2e-crud.mjs`) in CI.

### Changed

- Removed hardcoded `container_name` fields from all services in `docker-compose.yml` so operators can scale workers (`docker compose up -d --scale worker=2`) or run multiple stacks on a single host.
- Polished dashboard `QuickStart` with one-click Copy buttons (including a non-HTTPS clipboard fallback) for both the one-time raw API key and sample code, 5-language snippet tabs (`TypeScript SDK`, `cURL`, `Node.js`, `Python`, `Next.js / React`), starter API key scope presets (`events:write` vs `events:write` + `levels:read` + `users:write`), idempotent retries after partial failures, and a direct link to **Delivery Health** (`/dashboard/system`).
- Upgraded Analytics (`/dashboard/analytics`) with accessible keyboard-navigable `<Tabs>`, URL query-parameter persistence (`tab`, `range`, `startDate`, `endDate`), a guard against premature `range=custom` fetches before both dates are set, and authenticated `Blob` CSV downloads with toast feedback.
- Unified the Dashboard light theme (`html.light`) with the Website and Docs warm-paper palette (`#f6f4ef` canvas, `#fdfcfa` cards, `#e6e2da` borders, `#67676f` muted text) via shared `--light-*` tokens in `packages/ui/tokens.css`.
- Split the 1,104-line `RulesView` into modular sub-components and migrated `useRules` and `UserDetailView` onto `@tanstack/react-query` (`useQuery` / `useMutation`).
- Memoized `Intl.DateTimeFormat` instances per timezone in a bounded 256-entry LRU cache in `packages/progression/src/streaks.ts`.

### Fixed

- Fixed shared team goal contributions and payouts when a player switches teams during an active goal: paid rows remain immutable (`paidAt`), unpaid rows transition cleanly to the new active team and reset their amount, payouts key idempotently on `(goalId, userId)`, `goalsForPlayer` scopes `myContribution` to the active team, and deleting a team removes only unpaid contributions.
- Fixed `dashboard-context.tsx` keeping stale `selectedProject` and `selectedOrg` references after project/organization updates, so saved settings (`environment`, `promotesToProjectId`, `name`) reflect immediately without a page reload.
- Updated `apps/dashboard/scripts/walk.mjs` to select the `cURL` tab in `QuickStart` before verifying the sample request.

### Upgrading from 1.3.3

Pull the `v1.3.4` images (or set `GAMI_VERSION=1.3.4`) and run `docker compose up -d`. No database migrations or `.env` changes are required. `docker-compose.yml` no longer hardcodes `container_name` values; existing named Docker volumes are unchanged so your data stays intact.

## [1.3.3] - 2026-12-07

Hardening, reliability, SDK, and dashboard quality-of-life release across the API, worker, SDK packages, and web apps. There are no breaking changes, no `.env` changes, and no database migrations.

### Run it

```bash
curl -LO https://github.com/gami-fied/gami.fied/releases/download/v1.3.3/docker-compose.yml
curl -LO https://github.com/gami-fied/gami.fied/releases/download/v1.3.3/env.example
cp env.example .env
```

Fill in the five secrets in `.env`, then run `docker compose up -d`. Images are published for `linux/amd64` and `linux/arm64`.

### Packages

- `@gami.fied/sdk`, `@gami.fied/react` and `@gami.fied/elements` 1.3.3:
  - Added automatic token refresh via `getToken` / `getEndUserToken` with single-flight deduplication across concurrent requests and automatic SSE stream reconnection when end-user tokens approach expiry.
  - Added `'use client'` directives to React client entry bundles for seamless Next.js App Router compatibility.
  - Added `Retry-After` header support with jittered exponential backoff, safe retry guards preventing duplicate retries on non-idempotent `POST` requests without an idempotency key, and caller `AbortSignal` propagation across retries.

### Security

- Enforced weighted rate-limit charges and per-event 64 KB UTF-8 payload byte validation on `POST /v1/events/batch`.
- Guarded rule property path traversal in `resolveFieldPath` with `Object.hasOwn` and prototype-key rejection (`__proto__`, `constructor`, `prototype`).
- Added caller rate limiting and `403` enforcement for suspended organizations on `/v1/end-user-tokens`.
- Switched API rate limiting to a Redis sliding-window limiter with session-hashed dashboard proxy rate limiting, `/metrics` exemption, and standardized `429` error responses with `Retry-After` headers.
- Defaulted outbound webhook requests in `fetchWithSsrfProtection` to `redirect: 'manual'` to prevent redirect-based SSRF bypasses.
- Restricted `POST /api/projects/:projectId/events/test` to organization admins (`events:test`).

### Fixed

- Started the worker outbox poller only after `waitForRedis()` succeeds, and threw an `AggregateError` when worker sub-steps fail so failed jobs trigger BullMQ retries rather than silently committing.
- Propagated `AbortSignal` through `withStepTimeout` and throttled stale job reclaim/outbox/webhook polling (60s reclaim interval and deduplicated dispatch queries).
- Cast point wallet and league score aggregations to `::bigint` to prevent integer overflow, and added multi-batch pagination to `warnExpiringLots`.
- Configured Postgres `statement_timeout` and added a pool-size warning for worker database connections.
- Cached `/openapi.json` in memory, reset `registeredRoutes` on API app initialization, and removed `shell: true` (`DEP0190` warning) in `scripts/check-docs.mjs`.
- Fixed dashboard sidebar/shell hydration flicker, added explicit error and Retry banners on Analytics and Admin pages, synced `EventsView` filters with URL query parameters, added a non-HTTPS clipboard copy fallback, and fixed the broken relative docs link in `playground.astro`.

### Upgrading from 1.3.2

Pull the `v1.3.3` images (or update `@gami.fied/sdk`, `@gami.fied/react`, and `@gami.fied/elements` to `1.3.3`) and restart your containers. No database migrations or `.env` changes are required.

## [1.3.2] - 2026-11-29

Fixes from installing Gami.Fied from scratch the way a newcomer would: a worker that logged errors at every start and skipped its first cleanup, migration logs that looked like errors, a quick start whose checklist lagged behind, and an env template that passed example email settings to the containers. Nothing needs to change in your app, and there are no database migrations.

### Run it

```bash
curl -LO https://github.com/gami-fied/gami.fied/releases/download/v1.3.2/docker-compose.yml
curl -LO https://github.com/gami-fied/gami.fied/releases/download/v1.3.2/env.example
cp env.example .env
```

Fill in the five secrets in `.env`, then run `docker compose up -d`. Images are published for `linux/amd64` and `linux/arm64`.

### Packages

- `@gami.fied/sdk`, `@gami.fied/react` and `@gami.fied/elements` 1.3.2, with no changes. They are released with the server so the versions stay together.

### Fixed

- The worker waits for Redis before its first heartbeat and retention pass. Before, both failed at every start with "Stream isn't writeable", and data past its retention period waited for the next pass, six hours later.
- PostgreSQL notices, such as "column already exists, skipping", no longer print as raw objects during migrations, where they looked like errors on a first install. They go to the debug log.
- The dashboard's quick start updates the setup list and numbers on Overview as it goes. Before, the list still said "Next: Create an API key" after the quick start had made one, until the page was reloaded.

### Changed

- The env template (`env.example` in each release) leaves out what Docker Compose sets itself: the database and Redis addresses, and the example email settings, which were passed to the containers and sent mail to `smtp.example.com`. It marks `PLATFORM_BOOTSTRAP_SECRET` as required, as Compose does.
- The README, the SDK guide and the player token page say that making a player token needs an API key with the `users:write` scope. The key the quick start makes only sends events.
- A user's **Player view** tab lays its cards out in two columns that each stack their own cards, so a short card no longer leaves a gap beside a tall one.
- The habit tracker example uses `@gami.fied/sdk` 1.3.1.

### Upgrading from 1.3.1

Change the image tags to `1.3.2` (or set `GAMI_VERSION=1.3.2`) and run `docker compose up -d`. There are no database migrations and no new settings.

Your `.env` does not need to change. If you copied the old template, you can remove the `DATABASE_URL`, `REDIS_URL`, `REDIS_HOST` and `REDIS_PORT` lines, which Docker Compose ignores, and the example `SMTP_*` lines if you have no mail server.

## [1.3.1] - 2026-11-23

Polish from the first people to try Gami.Fied: more than a dozen dashboard fixes, including a rule editor that saved copies and rules with no conditions that could not be saved at all. Design files now carry mystery boxes and cosmetics, Developer Hub replaces the dashboard's copy of the API docs, the achievement form asks how a badge is earned, and there is a complete example app. Nothing needs to change in your app, and there are no database migrations.

### Run it

```bash
curl -LO https://github.com/gami-fied/gami.fied/releases/download/v1.3.1/docker-compose.yml
curl -LO https://github.com/gami-fied/gami.fied/releases/download/v1.3.1/env.example
cp env.example .env
```

Fill in `.env`, then run `docker compose up -d`. Images are published for `linux/amd64` and `linux/arm64`.

### Packages

- `@gami.fied/sdk` 1.3.1, with no changes to its API.
- `@gami.fied/react` 1.3.1 and `@gami.fied/elements` 1.3.1: `BadgeGrid` now shows badges given by a rule, a challenge or a prize, and the leaderboard shows a worn title on the player's own row.

### Added

- Design files and promotion between environments now carry cosmetics and mystery boxes and wheels, with their currency and unlocking achievement matched by key in the target project. The import preview warns about a box prize or cosmetic that names a currency, achievement or cosmetic neither the file nor the project has.
- An example app, [`examples/habit-tracker`](./examples/habit-tracker): a habit tracker in about 250 lines, an Express server and one page with the web components. It shows events sent from the server, player tokens in the browser, idempotency keys, coins spent on a mystery box and titles, and a game design imported from `gami-design.json`. Its `docker-compose.yml` starts it with Gami.Fied. See [Example app: a habit tracker](./docs/example-habit-tracker.md).
- `pnpm release:version <version>` sets the version in every place it is written. CI fails when they disagree, and a release stops if its tag, `package.json` or the changelog do not match.
- The Release workflow publishes the npm packages through npm's trusted publishing, with provenance and no stored npm token, and copies the images to Docker Hub when `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` are set.
- On a demo instance, a visitor who opens the demo page again while their demo is still live is offered **Continue your demo** first, with the time it has left, and can still start a new one. Before, every visit started a new demo and left the first one unreachable until it expired. `GET /api/demo` now includes the visitor's live demo as `current`.
- `CONTRIBUTING.md`, `SECURITY.md`, a code of conduct, and issue and pull request templates.
- Weekly dependency updates, CodeQL analysis, `pnpm audit` in CI, and a scan of each image that fails the build on a fixable critical vulnerability.

### Changed

- The website's playground is easier to read. On a wide screen, the send box, a short summary of the player and the results stay in view while the rules scroll, so a changed rule's result shows without scrolling, and what an event earned is listed first. The results show one view at a time: what happened, the player, or the timeline. The editor drops its boxes inside boxes, a rule with no conditions is one line until a condition is added, orange is kept for Add rule and Send event, and the badges, currencies and levels fold away.
- In the dashboard's rule dialog, a rule with no conditions says it runs on every event of its trigger. Before, it named the match mode ("all") as the trigger.

- The dashboard's API Docs page is gone. The website has the full reference and the guides, so Developer Hub now links to them, and its old address redirects to Developer Hub. Developer Hub shows what only this install knows: its API address, the project ID and the server version. It also has four starter snippets with that address filled in: send an event with curl, set up the SDK, make a player token, and show progress in React. A test sends the snippets' requests to a running API. The old SDK snippet left out `baseUrl`, so it only worked against `localhost`, and the old quick start offered a Python SDK that does not exist.
- The achievement form asks how a badge is earned, "By a rule or challenge" or "By progress toward a target", with a line on what the player sees for each. A saved badge earned by a rule lists the rules that give it, with a link that opens a new rule giving it. In the rule builder, choosing a badge that is already earned by progress shows a warning, because the rule can give it before the player reaches the target.

### Fixed

- Badges given by a rule, a challenge or a prize now appear in a player's achievement progress (`/v1/me/achievements/progress`), so `BadgeGrid` and `<gami-badge-grid>` show them. Before, only badges with automatic criteria appeared, and a player with only rule-given badges saw "No achievements yet".
- The leaderboard component (`Leaderboard` and `<gami-leaderboard>`) shows a player's worn title on their own row when they are below the top places. Before, it showed only on rows in the top places.
- A rule with no conditions can be saved from the dashboard. The rule routes now take `conditions: null`, which the dashboard sends for such a rule, and on an update `null` clears the rule's conditions. Before, creating or editing one answered "Invalid patch payload" or a similar 400.
- In the dashboard, saving an edited rule now closes the editor. Before, it stayed open as "Create Rule" with the rule's details still filled in, and saving again made a copy of the rule.
- The rule builder's "Award achievement" action lists the project's badges straight away. Before, it showed "No achievements yet" until the Achievements page had been opened in the same session. It also shows the chosen badge for a rule made through the API or a design file, which names the badge only by key.
- Buttons in the bottom-right corner of the dashboard, such as Previous and Next on paged tables, can be clicked again. An empty area kept for notifications covered them, even when no notification was showing.
- In onboarding, the organization and project slugs follow the whole name as it is typed. Before, they kept only the first letter. All four slug fields (onboarding and the header's create dialogs) now make slugs the same way, and stop following the name once you type your own slug.
- In the collapsed sidebar, the expand button no longer covers the logo. The logo is the expand button, and shows an arrow on hover or keyboard focus.
- On a user's Overview, Wallet, Community and Player view tabs, cards keep their own height instead of stretching to match the card next to them. The timeline and the friends feed scroll inside a fixed height.
- The analytics range buttons (24H, 7D and so on) no longer flash a white border or shift by a pixel when clicked.
- On achievement cards, Edit and Disable sit together on the right, and a long ID is cut short instead of pushing them apart.
- Controls side by side in the dashboard are the same height. Inputs, dropdowns and buttons now come in two heights, 36 px by default and 32 px for small, so a field next to a dropdown or a button lines up. This covers the rule dialog (conditions, actions and the test panel), the top bar, the toolbars on Analytics, Leaderboard, Users and Translations, and the search on the admin Audit Logs page. Form labels share one size and spacing.
- Scrollbars follow the theme in every browser. Before, Firefox showed its default scrollbar, and the light theme had a black track.

### Security

- The dashboard now sends a full Content-Security-Policy. Each page gets a fresh nonce, and only scripts carrying it, or loaded by one that does, can run. An injected script or inline event handler does nothing.
- The Docker images no longer contain build tools the running app never uses: esbuild's binary in the API and worker images, and npm and corepack in all three. Image scanners had flagged a critical issue in esbuild's bundled Go runtime and several in npm's own dependencies.

### Upgrading from 1.3.0

Change the image tags to `1.3.1` (or set `GAMI_VERSION=1.3.1`) and run `docker compose up -d`. There are no database migrations and no new settings.

- The dashboard's **API Docs** page is gone. Its old address, `/dashboard/developer/docs`, now opens Developer Hub, which links to the reference on the website.
- The rule routes now take `conditions: null`. On an update, `null` removes a rule's conditions. Sending no `conditions` field still leaves them as they were.

## [1.3.0] - 2026-11-15

Six new mechanics (mystery boxes, a season pass, teams and shared goals, cosmetics, leaderboard prizes and journeys), a notification inbox, translations, web push for browsers, and web components for sites that do not use React. This release also fixes a serious bug in backups and tightens player tokens, the Docker setup and rate limits. **Read "Upgrading from 1.2.0" below before you upgrade: four changes may need action from you.**

### Run it

```bash
curl -LO https://github.com/gami-fied/gami.fied/releases/download/v1.3.0/docker-compose.yml
curl -LO https://github.com/gami-fied/gami.fied/releases/download/v1.3.0/env.example
cp env.example .env
```

Fill in `.env`, then run `docker compose up -d`. Images are published for `linux/amd64` and `linux/arm64`.

### Packages

- `@gami.fied/sdk` 1.3.0, for your server and for player pages.
- `@gami.fied/react` 1.3.0, published to npm for the first time.
- `@gami.fied/elements` 1.3.0, new: the same components as HTML elements.

### Added

- **Web components.** `@gami.fied/elements` gives every component as an HTML element, such as `<gami-leaderboard period="weekly">`, for Vue, Svelte and plain pages. One script, one shared connection, and the same `--gami-*` variables for theming. See [the guide](docs/web-components.md).
- **A notification inbox for players.** `GET /v1/me/notifications` now returns `read`, `readAt`, the total `unreadCount` and `hasMore`, and takes `unread`, `limit` and `before`. New: `GET /v1/me/notifications/unread-count`, `POST /v1/me/notifications/:id/read` and `POST /v1/me/notifications/read-all`, which work with a read-only token. `NotificationInbox` in the React package.
- **Translations.** Names, descriptions and notification text in each player's language, with `pt-BR` falling back to `pt` and then to the original. A new **Translations** page, a `locale` on users, `POST /v1/me/locale`, and a `locale` option on the SDK client. See [the guide](docs/translations.md).
- **Web push for browsers.** Connect **Browser push (web)** under Integrations and call `gami.me.enableWebPush()`. Messages are encrypted for the one browser and signed with a key pair made for your project, with no other service in between.
- `POST /v1/me/devices/remove` removes a device with its token in the body, for tokens too long for a path.
- **Mystery boxes and wheels.** Random rewards with weighted items, odds that players can read, an optional cost, a daily limit, and a guaranteed rare item after a run of bad luck. A new **Mystery boxes** page, `GET /v1/me/boxes` and `POST /v1/me/boxes/:boxKey/open`.
- **Season pass.** A track of tiers that players climb with the XP they earn during a season, with a free lane and a premium lane bought with a currency or given by your server.
- **Teams and shared goals.** Players join a team, teams are ranked by XP, and a goal sets one target for everyone or for each team. Everyone who contributed is paid when it is reached.
- **Cosmetics.** Titles, avatar frames and profile items that are unlocked by a badge, bought, won or given, and worn. `/v1/me` and leaderboard rows carry what a player wears.
- **Leaderboard prizes.** Pay a range of places on the daily, weekly or monthly board when the period ends. Until now a plain board paid nothing.
- **Journeys.** Chains of challenges where finishing one opens the next, with a prize for finishing the last.
- These six share one prize format (XP, a currency, a badge or a cosmetic), have their own feature switches, and come with SDK calls (`gami.me.*`, `gami.mechanics.*`), React components (`MysteryBox`, `SeasonPass`, `SharedGoals`, `TeamCard`, `JourneyPath`, `CosmeticLocker`) and four new webhook events (`box.opened`, `goal.completed`, `journey.completed`, `leaderboard.prize_paid`). See [the guide](docs/boxes-passes-teams-and-journeys.md).
- A `prize_won` notification type, sent for goal, leaderboard and journey prizes.
- **End a player's tokens early.** `POST /v1/users/:userId/tokens/revoke` (`gami.endUserTokens.revoke(userId)`) ends every token made for that player so far, for sign-out.
- **Limits per API key and per player.** One API key may make 600 requests a minute outside event ingestion (`RATE_LIMIT_KEY_MAX`), and one player's tokens 300 (`RATE_LIMIT_PLAYER_MAX`), so a single key or player cannot use up what an address is allowed.
- **`TRUST_PROXY` takes a number or addresses.** `TRUST_PROXY=1` trusts one proxy in front of the API, and `TRUST_PROXY=10.0.0.0/8` trusts only proxies in that range. `true` and `false` work as before.
- **Search does things.** Ctrl+K now offers actions such as Create rule, New API key and Invite teammate. `?` lists keyboard shortcuts, and `g` then a letter goes to a page.
- Tables for rules, challenges and API keys sort by column.
- **Player view.** Each user in the dashboard has a tab that shows what that player sees through the React components, using a short read-only token for them alone.
- Search finds rules, achievements and rewards by name. Filters, searches and page numbers on Leaderboard, Events, Team and Audit Logs are kept in the address, so a view can be refreshed or shared.
- **Website:** a light theme for the marketing pages, which follows the choice made in the docs; pages comparing Gami.Fied with Trophy and with Open Loyalty; and a caption track for the product tour.
- **Website:** a [component gallery](https://gami.fied.cc/components/), four use-case pages, a cost calculator on the pricing page, and a docs home page with links back to the rest of the site. On phones the home page diagram is stacked and readable, controls are large enough to tap, the comparison table keeps its first column in view, and the playground has tabs.
- A [threat model for player tokens](docs/player-token-security.md), and API docs for every `/v1/me` route, including the ones that change things.

### Changed

- The React stylesheet now sets its default variables on the page root instead of on each card. Until now a `--gami-*` value set on a parent element was overridden by the card itself and had no effect; now it applies. If you worked around that by targeting `.gami-card`, your rule still works.
- `gami.me.unregisterDevice(token)` now sends the token in the body. `gami.me.deleteDevice(token)` keeps the old form.
- `GET /v1/me` now includes `cosmetics`, each row of `GET /v1/me/leaderboard` includes `title` and `frameUrl`, and each row of `GET /v1/me/challenges` includes `locked`.
- **Player tokens are read-only unless you ask for more.** `POST /v1/end-user-tokens` takes `access: "read"` (the default) or `"write"`, and every `/v1/me` request that is not a `GET` now needs a write token; a read-only one gets `403 TOKEN_READ_ONLY`. **If your app lets players buy rewards, add friends, give kudos, use an invite code or register a device with a token, create that token with `access: "write"`** (`gami.endUserTokens.create({ userId, access: 'write' })`). Tokens were documented as read-only before, but were not.
- **Containers are locked down.** The API, worker and dashboard run with a read-only file system, no Linux capabilities and no way to gain privileges. Only the backups volume and `/tmp` can be written. If you added your own volume mounts or write files elsewhere, check them after upgrading.
- The release's `env.example` now names the release instead of `latest`, which had overridden the pinned version in the compose file. GitHub Actions are pinned to commits.
- Live streams for players check for missed updates every two minutes instead of every 15 seconds. Updates still arrive at once, because a stream is told when something changes. A dashboard stream closes within a minute of its user signing out or losing access.
- Batches of events, from `POST /v1/events/batch` and from connectors, are written in one transaction.
- **The dashboard menu is regrouped.** Pages are grouped as Progression, Economy, Players, Activity, Connect and Manage. Groups fold, and Connect and Manage start folded. Browser tabs now name the page and project, text is never smaller than 12 px, tabs work with the arrow keys, and there is a "Skip to content" link.
- **The API and dashboard ports are published on `127.0.0.1` only.** `docker-compose.yml` used to publish them on every network interface, which let people reach the API around a reverse proxy. **If you open the dashboard at `http://your-server:3000` without a proxy, set `BIND_ADDRESS=0.0.0.0` in `.env`,** or put a proxy in front. Platforms that route through the Docker network, such as Coolify and Dokploy, are not affected.
- **Opening an unsubscribe link now asks first.** The link shows a page with an Unsubscribe button, so mail scanners that open links no longer unsubscribe people. One-click unsubscribe from mail clients works as before.
- **Sign-in lockout is per address.** Failed sign-ins are counted for an email and an address together, so someone sending wrong passwords locks out their own address and not the account's owner. An account as a whole still locks after ten times the limit, or 50 failures, from all addresses.
- **Adding a friend now sends a request.** `gami.me.addFriend(code)` answers `{ friends: false, status: 'requested' }`, and the two players become friends when the other accepts with `gami.me.acceptFriend(code)`, or at once if they had already asked. Before, anyone who had a player's invite code became their friend and could see their feed. New: `gami.me.friendRequests()` and `gami.me.declineFriend(code)`. Linking players from your server with an API key is unchanged.

### Fixed

- **The dashboard no longer goes blank for ten seconds under steady use.** The sign-in library limited session checks to about 100 from one address before a ten-second block, and with the default compose file everyone's requests reach the API from the dashboard's one address. Pages showed only a loading skeleton until the block ended. Session checks are no longer counted by that limit; sign-in, sign-up and password routes still are.

- Editing a challenge or an XP boost no longer moves its start and end times. The form showed them in UTC but saved them as local time, so every save shifted them by your time-zone offset.

- **Browsers on another site can call the player routes that change things.** CORS for `/v1/me` allowed only `GET`, so buying a reward or adding a friend from a customer's site failed before it was sent.
- Connectors now follow the same rules as `POST /v1/events`: a suspended organization, connectors switched off, or either event rate limit stops them taking events. Creating, changing, rotating and deleting a connector is written to the audit log.
- A `/v1` request was counted twice against the limit per address, and looked its API key up twice. It is now counted and checked once.
- Mail clients' one-click unsubscribe was refused with `415`, because the request is a form post. It is accepted now.
- The first-admin bootstrap secret is compared in constant time, and allows five attempts an hour per address and per account.
- Rate-limit counters set their expiry in the same step as the count, so a failure in between can no longer block an address for good.
- A player can no longer read another player's purchase, and its code, by sending that purchase's idempotency key. The request now gets `409 IDEMPOTENCY_KEY_IN_USE`.
- A player token stops working as soon as its player is deactivated or erased, instead of lasting until it expires.
- Tokens in a query string, such as the one a live stream uses, are no longer written to the request log.
- Share links are built from `BETTER_AUTH_URL` and live under `/v1/share/`, so they work behind a reverse proxy and cannot be pointed at another host. `/share/` links made earlier keep working.
- **Restoring a backup no longer loses data.** Backups held only the 22 tables that existed at 1.0, and a restore emptied every other table, including XP totals, streaks, wallets, the store, leagues and referrals. Backups now hold every table except sessions, short-lived codes and queued deliveries, and the list is built from the schema. **Make a new backup after upgrading.** A restore now refuses a backup made by an earlier version unless you pass `--partial`, and changes nothing if it fails part way. See [Backups](docs/backups.md).
- **Organization exports hold everything.** An export now includes streaks, wallets, the store, leagues, segments, referrals, campaigns, boosts and limits, and achievement progress, as format version 2. Version 1 files can still be imported.
- **Imports keep your own IDs and keys.** An import used to add `_imp_<n>` to each player's external ID and to achievement and challenge keys, so your app could not find imported players and imported rules awarded badges that did not exist. They are now kept exactly. Projects keep their name and slug unless the organization already has that slug.
- **Imports respect the organization's limits.** An import is counted against the project limit, is refused for demo organizations, and leaves out rules, challenges, levels and segments that the dashboard would not accept, listing each one. A file can no longer refer to rows outside itself.

- On hosts that also put the dashboard on a shared network, such as Dokploy and Coolify, the dashboard could reach another app's container called `api` instead of Gami.Fied's, and every API call failed. The compose files now give the API, Postgres and Redis names no other app uses (`gami-api`, `gami-postgres`, `gami-redis`), and connect through those.

### Upgrading from 1.2.0

Take a backup first, then set `GAMI_VERSION=1.3.0` and run `docker compose pull` and `docker compose up -d`. Four migrations run by themselves (`0041` to `0044`). They add tables and columns and change no existing data.

Check these four things:

1. **Player tokens are read-only by default.** If players buy rewards, add friends, give kudos, use an invite code or register a phone from your app, create their token with `access: "write"`. Otherwise those calls answer `403 TOKEN_READ_ONLY`.
2. **Ports are published on `127.0.0.1` only.** If you open the dashboard at `http://your-server:3000` with no reverse proxy, set `BIND_ADDRESS=0.0.0.0` in `.env`, or put a proxy in front.
3. **Containers have a read-only file system.** If you added your own volume mounts, or something of yours writes inside a container, check it after upgrading.
4. **Adding a friend sends a request.** `gami.me.addFriend(code)` no longer makes two players friends at once; the other player accepts with `gami.me.acceptFriend(code)`.

Also worth knowing:

- **Make a new backup after upgrading.** Backups made by 1.2.0 and earlier hold only 22 tables. See [Backups](docs/backups.md#backups-made-by-120-and-earlier).
- The new mechanics, translations and web push are on by default and do nothing until you set them up. The platform administrator can turn each off under **Features**.
- With SDK 1.3.0, `gami.me.unregisterDevice(token)` calls a route that only 1.3.0 servers have. Upgrade the server before the SDK.

## [1.2.0] - 2026-11-13

Gami.Fied now has a home at [gami.fied.cc](https://gami.fied.cc): a website with the docs, an API reference, an in-browser playground and a live demo you can start without signing up. The product gains design files and a demo mode for running that demo yourself. Everything is additive: `/v1` keeps working as it did, and nothing has to change in your app.

### Run it

```bash
curl -LO https://github.com/gami-fied/gami.fied/releases/download/v1.2.0/docker-compose.yml
curl -LO https://github.com/gami-fied/gami.fied/releases/download/v1.2.0/env.example
cp env.example .env
```

Fill in `.env`, then run `docker compose up -d`. Images are published for `linux/amd64` and `linux/arm64`.

### Added

- Design files: download a project's design (currencies, achievements, levels, streaks, segments, leagues, rules, challenges, boosts, limits and store rewards) as JSON, preview what a file would add or change, and import all or part of it, from the API (`/api/projects/:projectId/design`) or the dashboard's **Promote changes** page. See [Connectors, environments and plugins](docs/connectors-environments-and-plugins.md#design-files).
- Demo mode for running a public live demo: `GAMI_DEMO_MODE=true` lets visitors start a seeded, locked-down workspace that deletes itself after a day, behind a Cloudflare Turnstile check and per-address limits. A demo instance sends no email. See [Live demo](docs/live-demo.md).
- One-click deploy files for Render, DigitalOcean App Platform and Coolify, described in [One-click deploys](docs/install/one-click.md). They have not been tried on those platforms yet.
- The website (`apps/website`): product pages, the docs with search and the docs for earlier releases, the API reference, the playground, a blog and this changelog.

### Fixed

- Rules built in the dashboard's visual editor with an "Award achievement" action can now be saved. The editor stored the achievement's id without its key, which the API needs, so saving failed.
- "Is in" and "is not in" conditions from the visual editor are saved as lists, as the API requires, instead of as one piece of text.
- The dashboard reaches the API when `API_URL` is given without `http://`.

### Changed

- The dashboard, docs and README use the Gami.Fied mark.
- The rules engine's plugin loader moved to `@gami/rules/node`, so the rest of the engine runs in a browser.

### Upgrading from 1.1.0

Set `GAMI_VERSION=1.2.0` and run `docker compose up -d`. One migration adds a column to `organizations` for demo workspaces; no data changes. The demo settings are all off unless you set `GAMI_DEMO_MODE`.

## [1.1.0] - 2026-11-08

A large feature release: streaks, a points economy and reward store, leagues and social play, inbound connectors, staging environments, plugins, and controls for platform administrators. Everything is additive: `/v1` keeps working as it did, and nothing has to change in your app.

### Run it

```bash
curl -LO https://github.com/gami-fied/gami.fied/releases/download/v1.1.0/docker-compose.yml
curl -LO https://github.com/gami-fied/gami.fied/releases/download/v1.1.0/env.example
cp env.example .env
```

Fill in `.env`, then run `docker compose up -d`. Images are published for `linux/amd64` and `linux/arm64`.

### Added

**Progression**

- Streaks: daily or weekly, counted in each user's own time zone, with automatic freezes, live reads and a history. Read them with `gami.streaks`, `GET /v1/streaks` and `GET /v1/users/:userId/streaks`.
- Achievements can earn themselves from a count, total, unique values or a streak, with tiers, bonus XP and secret badges.
- Challenges can be steps done in order, can count only events that meet conditions, and can repeat every day or week.
- Rules can compare a total over past events, such as spending this month, and fire once when it is reached.
- Expression conditions in rules, using a safe subset of JSONLogic.
- Rule drafts, publishing, history and rollback, and backtests that replay a rule over past events and estimate XP inflation before it goes live.
- Boosts such as double XP weekends, XP caps and cooldowns, a blocked-XP log, velocity flags with a review queue, and hiding people from rankings.

**Economy**

- Currencies and wallets: points that can expire, spent soonest-to-expire first, with a warning three days before they do.
- A reward store with stock, per-person limits, code pools and generated coupon codes. Purchases cannot oversell, and can be fulfilled or cancelled with a refund. New `reward.redeemed` and `reward.cancelled` webhooks, the `award_currency` rule action, `gami.store`, `gami.me.store()` and `gami.me.redeem()`.

**Competition and community**

- Segments, and leaderboards narrowed to a segment, to a player's friends, or to people who share the player's country or another attribute, plus team and country boards by total or average XP.
- Leagues: tiers of small groups that compete each week or day, with promotion and relegation.
- Friends, kudos, an activity feed, signed share-card images, and invite codes that reward both sides, with a `referral.completed` webhook.
- Live updates: `GET /v1/me/stream` pushes notifications and XP to players, and the dashboard refreshes as things happen.
- `@gami.fied/react`: a provider, hooks and components for levels, badges, streaks, leaderboards, challenges, notifications and toasts, and `GET /v1/me/leaderboard`.

**Messaging and integrations**

- Campaigns: streak reminders, weekly recaps and win-back emails with editable templates and timing.
- Integrations for Slack, Microsoft Teams and any HTTPS webhook, and push notifications through Firebase and Apple, with `POST /v1/me/devices`.
- Connectors that receive events from Segment, RudderStack, Stripe and GitHub, with signature checks and idempotent delivery.
- Plugins: rule actions of your own, loaded from `GAMI_PLUGINS`.

**Platform**

- Staging and development projects with `gami_test_` keys, and promotion of a project's design to production with references fixed and rule history kept.
- Platform administrators can turn features on and off for the whole instance or one organization. Base features stay on, and dependencies are followed both ways with a confirmation that lists what else changes.
- Organization rules with instance defaults: project and member limits, allowed email domains, API key lifetimes, API address allowlists, event rate limits and required player-token sites. Administrators can also change member roles, remove members, revoke every API key and sign everyone out.
- A profile page for each user with their XP ledger, wallet, streaks, achievements, challenges, leagues and friends.
- `GET /metrics` serves Prometheus metrics. Set `METRICS_BEARER_TOKEN`, or sign in as a platform admin. Sample alert rules are in `deploy/prometheus`.
- Structured JSON logging with `LOG_LEVEL` and `LOG_FORMAT`.

**Documentation**

- New guides: `docs/economy-and-store.md`, `docs/social-and-competition.md`, `docs/connectors-environments-and-plugins.md`, `docs/platform-administration-features.md`, `docs/operations.md` and `docs/performance.md`.
- `docs/permissions.md`, generated from the registered routes, with a test that fails when it drifts. The OpenAPI document covers every new `/v1` route.

### Changed

- The all-time leaderboard reads from an index, so a page of 20 takes about 1.5 ms instead of about 185 ms at 100,000 users.
- API key checks use one query, and `last_used_at` is written at most once a minute.
- Level distribution and challenge summaries are counted in SQL.
- Analytics CSV exports of users, events, XP and achievements are streamed in batches instead of being limited to 5,000 rows in memory.
- The worker handles several events at once, and on shutdown waits for running jobs and the current poll.

### Upgrading from 1.0.0

Set `GAMI_VERSION=1.1.0` and run `docker compose up -d`. The `migration` container applies the new database migrations before the API starts; they only add tables and columns, so no data changes.

New optional settings, all with safe defaults:

| Setting | Default | What it does |
| --- | --- | --- |
| `METRICS_BEARER_TOKEN` | unset | Lets a scraper read `GET /metrics` |
| `LOG_LEVEL`, `LOG_FORMAT` | `info`, `json` in production | Log detail, and `json` or `text` lines |
| `WORKER_CONCURRENCY` | `4` | Events the worker handles at once |
| `DATABASE_POOL_MAX` | `10` | Database connections per process |
| `OUTBOX_STEP_TIMEOUT_MS`, `SMTP_TIMEOUT_MS` | built in | Time limits for delivery steps and email |
| `GAMI_PLUGINS` | unset | Plugin modules to load, for both the API and the worker |

Every feature is on after the upgrade. Turn any of them off in **Admin → Features**.

### Known limits

- Push notifications are tested against stand-ins for Apple and Google, not real accounts.
- `@gami.fied/react` is tested by rendering on the server, not yet in real browsers, and is not published to npm yet.
- Routes under `/api/projects` serve the dashboard and can change without notice. Build on `/v1`.

## [1.0.0] - 2026-11-06

The first public release of Gami.Fied Community Edition: a self-hosted engine that turns events from your app into XP, levels, achievements, challenges and leaderboards.

### Run it

```bash
curl -LO https://github.com/gami-fied/gami.fied/releases/download/v1.0.0/docker-compose.yml
curl -LO https://github.com/gami-fied/gami.fied/releases/download/v1.0.0/env.example
cp env.example .env
```

Fill in `.env`, then run `docker compose up -d`. Images are published for `linux/amd64` and `linux/arm64`.

### What's included

**Engine**

- Events with duplicate protection, sent one at a time or in batches of up to 100.
- A rules engine with conditions, previews, and a trace showing why a rule fired.
- XP history, levels, achievements, challenges, and all-time, daily, weekly and monthly leaderboards.
- In-app and email notifications, signed webhooks with retries and replay, and Discord integration.

**Developers**

- A stable `/v1` API. The API key identifies the project, and any endpoint with a user in its path accepts your own user ID.
- API keys with scopes, expiry and rotation.
- Short-lived end-user tokens for safe use in browsers, with the `/v1/me` endpoints.
- `@gami.fied/sdk` 1.0.0 for TypeScript, MIT licensed so it works in closed-source apps. The server stays AGPL-3.0.
- A full API reference in the dashboard, with every parameter, body, response and error, and samples in cURL, JavaScript and Python. Tests check every documented example against the real API.

**Dashboard**

- Clear navigation, an Overview of what's happening, search with Ctrl K, and a quick start from nothing to a user earning XP.
- Owner, admin and member roles, with project-level access and audit logs.
- Analytics with CSV exports, plus delivery health for each project.
- Dark and light themes, reduced motion support, and layouts for phones, tablets and wide screens.

**Self-hosting**

- A platform admin area for organizations, security, sessions, storage, backups and server settings.
- Organization data export and import, retention settings, and user erasure for privacy requests.
- Prebuilt Docker images, and a smoke test in CI that runs the real stack.

### Changed since 1.0.0-rc.2

- Pages load faster: Overview makes 5 API calls instead of 12, and moving between pages no longer reloads everything.
- Plain members no longer see end-user email addresses, in the dashboard, the API or CSV exports.
- Sidebar items are grouped, and Members, Invitations and Data moved under **Team**.
- All pages share one header, one focus style, and shared checkboxes, dropdowns and dialogs.
- `GET /api/projects/:projectId/users` accepts a `sort` of `newest`, `oldest` or `name`.

### Security

- Upgraded Next.js to 16.4, Better Auth to 1.7, Fastify to 5.12, Nodemailer to 10 and Zod to 4, along with their dependencies. This fixes every known advisory at release, including critical ones in Next.js and Better Auth, and an authentication bypass in Fastify.
- Removed the unused Better Auth organization plugin, so its `/api/auth/organization/*` routes no longer exist. Organization features use their own routes, which enforce your permission rules.

### Upgrading from a release candidate

Update `GAMI_VERSION` to `1.0.0` and restart. There are no database migrations or new settings.

Optional: to skip a hop through the dashboard, send `/api/*` and `/v1/*` straight to the API at your reverse proxy. See `Caddyfile.example`.

### Known limits

- Leaderboards and some summaries are calculated from the database on each read, and no load test has been published yet. Large installs should test first.
- Routes under `/api/projects` serve the dashboard and can change without notice. Build on `/v1`.

## [1.0.0-rc.2] - 2026-11-05

Second release candidate. Added prebuilt Docker images, the release workflow, and the dashboard work above in its first form.

## [1.0.0-rc.1] - 2026-08-19

First release candidate.

[1.3.2]: https://github.com/gami-fied/gami.fied/compare/v1.3.1...v1.3.2
[1.3.1]: https://github.com/gami-fied/gami.fied/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/gami-fied/gami.fied/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/gami-fied/gami.fied/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/gami-fied/gami.fied/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/gami-fied/gami.fied/compare/v1.0.0-rc.2...v1.0.0
[1.0.0-rc.2]: https://github.com/gami-fied/gami.fied/compare/v1.0.0-rc.1...v1.0.0-rc.2
[1.0.0-rc.1]: https://github.com/gami-fied/gami.fied/releases/tag/v1.0.0-rc.1
