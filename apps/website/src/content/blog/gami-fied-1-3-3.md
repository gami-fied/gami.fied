---
title: 'Gami.Fied 1.3.3: tougher security, resilient workers, and smarter SDKs'
description: Automatic token refresh and Next.js App Router support in the SDKs, sliding-window rate limits and SSRF hardening on the API, reliable worker retries, and dashboard UX fixes.
date: 2026-12-07
tags: [release]
draft: false
---

Gami.Fied 1.3.3 is a hardening and reliability release across the whole stack — smarter SDKs for frontend apps, tighter rate limiting and SSRF protection on the API, safer background job retries, and a handful of quality-of-life fixes in the dashboard and [playground](/playground/). 🛡️

There are no breaking changes, no `.env` changes, and no database migrations.

## 📦 Smarter SDKs and Next.js App Router support

`@gami.fied/sdk`, `@gami.fied/react`, and `@gami.fied/elements` are all updated to `1.3.3`:

- **Automatic token refresh and live stream reconnects.** Pass a `getToken` or `getEndUserToken` callback to the client or React provider, and concurrent requests share a single in-flight refresh without racing. Long-lived SSE event streams also reconnect smoothly before an end-user token expires.
- **Zero-friction Next.js App Router support.** React client entry bundles now ship with `'use client'` directives out of the box, so you can drop `<Leaderboard />`, `<BadgeGrid />`, and hooks straight into Next.js pages without extra wrapper files.
- **Better retries and cancellation.** The HTTP client honors `Retry-After` headers with jittered exponential backoff, skips unsafe automatic retries on non-idempotent `POST` requests without an idempotency key, and forwards caller `AbortSignal` cancellations across retry attempts.

## 🔒 Tighter API and webhook security

- **Sliding-window rate limiting and `429` consistency.** API rate limiting now uses a Redis sliding-window limiter with standardized `429` JSON envelopes and `Retry-After` headers, weighted charges on `POST /v1/events/batch` (plus 64 KB UTF-8 payload byte validation per event), `/metrics` exemption for scrapers, and session-hashed rate limiting on the dashboard proxy.
- **Safer token minting and rule evaluation.** `/v1/end-user-tokens` adds caller rate limiting and rejects suspended organizations with `403`. In the rules engine, `resolveFieldPath` now checks `Object.hasOwn` and blocks prototype keys (`__proto__`, `constructor`, `prototype`).
- **Webhook redirect protection and admin test guard.** Outbound webhook fetches in `fetchWithSsrfProtection` default to `redirect: 'manual'` so HTTP redirects cannot bypass SSRF host checks, and `POST /api/projects/:projectId/events/test` is restricted to organization admins (`events:test`).

## ⚙️ Resilient workers and safer database queries

- **Clean startup and real job retries.** The outbox poller now waits until `waitForRedis()` succeeds before starting, and failed sub-steps inside `processEventJob` raise an `AggregateError` so BullMQ retries the job instead of silently committing partial state.
- **Bounded work and lower DB overhead.** Step timeouts propagate `AbortSignal` cleanly, stale job reclaim and webhook/outbox polling are throttled and deduplicated, Postgres connections enforce `statement_timeout` with a worker pool-size warning, point wallet and league score sums cast to `::bigint` to avoid integer overflow, and `warnExpiringLots` paginates across batches.
- **Faster OpenAPI serving.** `/openapi.json` is cached in memory and `registeredRoutes` resets cleanly on app initialization.

## ✨ Dashboard and website polish

- **No more hydration flicker.** Sidebar and shell layouts render without initial state jumps.
- **Clear recovery on errors.** Analytics and Admin pages now surface explicit error banners with a **Retry** button instead of failing silently.
- **Shareable event filters and HTTP fallback.** `EventsView` syncs active filters with URL query parameters, copying keys works even outside HTTPS contexts, and the [playground](/playground/) docs link points to the right place.

## Upgrading

Pull the `1.3.3` server images (or update `@gami.fied/sdk`, `@gami.fied/react`, and `@gami.fied/elements` to `1.3.3`) and restart with `docker compose up -d`. No database migrations or `.env` edits are needed. Full details are in the [changelog](/changelog/).
