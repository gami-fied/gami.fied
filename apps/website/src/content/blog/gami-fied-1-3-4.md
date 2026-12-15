---
title: 'Gami.Fied 1.3.4: scalable self-hosting, smoother onboarding, and a full testing safety net'
description: Horizontally scalable Docker Compose with worker healthchecks, one-command secret setup, polished QuickStart and Analytics, warm-paper light mode in the dashboard, and hundreds of new unit, browser, and E2E tests.
date: 2026-12-15
tags: [release]
draft: false
---

Gami.Fied 1.3.4 makes self-hosting simpler from minute one, gives the dashboard a calmer and more consistent light theme alongside faster onboarding and Analytics workflows, and backs everything up with hundreds of new automated tests across unit, headless Chromium, and full Docker E2E layers. 🧪

There are no breaking changes, no `.env` migration steps, and no database migrations.

## 🐳 Easier, scalable self-hosting

- **One-command `.env` bootstrap (`pnpm init-env`).** Setting up Gami.Fied for the first time no longer means running `openssl rand -hex 32` five times by hand. Running `pnpm init-env` (from [the Docker Compose install guide](/docs/install/docker-compose/)) populates only the missing required secrets in `.env`, sets strict `0600` permissions, never overwrites values you already configured, and supports `--dry-run` and `--output`.
- **Horizontally scalable workers & built-in healthchecks.** We removed hardcoded `container_name` values from `docker-compose.yml`, so you can scale workers with `docker compose up -d --scale worker=2` or run multiple stacks on one host. The `worker` service now also reports a real Docker `healthcheck`, and all containers ship with bounded `json-file` log rotation and memory limits.

## ✨ Smoother onboarding, Analytics & warm-paper light mode

- **A friendlier QuickStart.** Pick a template and get one-click **Copy** buttons for both the raw API key and code snippet (with a non-HTTPS clipboard fallback), five language tabs (**TypeScript SDK**, **cURL**, **Node.js**, **Python**, **Next.js / React**), starter API key scope presets (`events:write` vs `events:write` + `levels:read` + `users:write`), idempotent retries if a step partially fails, and a direct link to **Delivery Health**.
- **Accessible, shareable Analytics.** `/dashboard/analytics` now uses keyboard-navigable `<Tabs>`, keeps `tab` and date filters synced in the URL, waits until custom date ranges have both dates before querying, and downloads CSV exports via authenticated `Blob` fetches with toast feedback instead of `window.open`.
- **Warm-paper light theme parity.** The Dashboard light theme now shares the same tuned warm-paper surface, border, and high-contrast muted-text palette (`#f6f4ef` / `#fdfcfa` / `#e6e2da`) as the website and [docs](/docs/).
- **Cleaner rules architecture & instant settings refresh.** `RulesView` has been modularized into focused sub-components with `@tanstack/react-query` backing rules and player details, and saving project environment or promotion settings now updates context immediately without waiting for a full page reload.

## ⚙️ Engine correctness & timezone performance

- **Duplicate-proof team switching on shared goals.** Players who switch teams mid-goal cleanly transition unpaid progress to their new team while already-paid rewards stay immutable and deduplicated by `(goalId, userId)`.
- **Cached streak timezone formatters.** `Intl.DateTimeFormat` instances are now memoized per timezone in a bounded 256-entry LRU cache instead of being reallocated on every `isValidTimeZone` and `localDayIndex` call.

## 🛡️ A real testing safety net

- **Zero-test packages covered (`@gami/rewards`, `@gami/ui`) & expanded worker suites.** Added deterministic unit tests for FIFO wallet lot spending, expiring-lot warnings, XP/achievement/prize/journey/referral rewards, UI controls, visual rule builders, and worker processors, outbox timeouts, streaks, lifecycle/maintenance jobs, and velocity limits.
- **Dashboard component & hook suites.** Added Testing Library tests covering `QuickStart`, `CommandPalette`, `RulesView`, `EventsView`, `UserDetailView`, `AnalyticsPage`, and shared hooks.
- **Headless Chromium + `axe-core` tests for `@gami.fied/react` and CI CRUD E2E.** Added real Chromium browser verification of `getToken` refresh, live SSE toasts, interactive mystery boxes, keyboard navigation, and accessibility (`axe-core`) for React components, plus a mutating end-to-end Playwright CRUD suite running against the full Docker Compose stack in CI.

## Upgrading

Pull the `1.3.4` server images (or set `GAMI_VERSION=1.3.4`) and run `docker compose up -d`. Because `docker-compose.yml` no longer sets fixed `container_name` values, Compose will recreate containers under service-scoped names while preserving all existing named data volumes. Zero database migrations or `.env` changes are required — full details are in the [changelog](/changelog/).
