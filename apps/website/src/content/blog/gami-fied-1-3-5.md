---
title: 'Gami.Fied 1.3.5: security hardening, reliable disaster recovery, native arm64 builds, and SDK fixes'
description: Critical security and auth fixes, safe project/org deletion and fresh-DB backup restores, native linux/arm64 release builds without QEMU, and Node 18-compatible @gami.fied/sdk fixes.
date: 2026-12-28
tags: [release]
draft: false
---

Gami.Fied 1.3.5 is a zero-migration hardening release focused on closing critical security and auth gaps, fixing data-integrity and disaster-recovery workflows, moving `linux/arm64` image builds onto native runners, and polishing [`@gami.fied/sdk`](/docs/sdk/). 🛡️

There are no breaking changes, no `.env` migration steps, and no database migrations.

## 🔒 Security & authentication hardening

- **Discord SSRF & integration URL validation.** `DiscordIntegrationProvider` now routes requests through `fetchWithSsrfProtection` with `redirect: 'manual'` and a 10-second timeout, stops echoing remote non-2xx response bodies, strips reserved credential keys from user-supplied `config` on `POST`, and validates webhook URLs on both `POST` and `PATCH` integration routes.
- **Safer password changes.** Removed plaintext `password` writes from `PUT /api/user/profile` and added a dedicated **Change Password** card in the dashboard profile settings backed by Better Auth's `authClient.changePassword`.
- **Signed session cookies in rate limiting.** `ipRateLimitHook` now verifies Better Auth's HMAC-SHA256 session cookie signature before isolating per-session buckets, so forged or unsigned cookies fall back to IP rate limiting instead of bypassing limits or flooding Redis.
- **Cross-tenant invitation guard.** Organization invitations validate that every `projectId` belongs to the target organization on creation and re-verify ownership inside the accept transaction.
- **Signature-first, weighted connectors.** Incoming connector webhooks verify their signature before charging project or organization rate limits, cap batch sizes and per-event payloads, and charge rate-limit weight by item count for Segment and RudderStack batches.
- **Hardened dashboard proxies.** Next.js `/api` and `/v1` proxy routes block path traversal (`..`, `%2e%2e`), strip hop-by-hop headers, and enforce bounded request body limits (streaming larger allowed imports safely).

## 🛟 Data integrity, disaster recovery & native arm64 releases

- **Per-user achievement tier bonus XP.** Tiered bonus XP idempotency keys now include `userId` (`ach-tier:<achievementId>:<userId>:<tier>`), so every player unlocking Tier 2+ receives their bonus XP while retries remain idempotent.
- **Bounded HTTP route metrics.** Unmatched routes collapse to `__unmatched__`, query strings and hash fragments are stripped, methods are normalized, and route stats cap at 200 entries with an `OTHER __other__` overflow bucket — preventing unbounded 404 memory growth, Prometheus cardinality explosions, and query-string secret leaks.
- **Safe deletion with custom currencies.** Deleting a project, deleting an organization, or cleaning up expired demos now removes currency-referencing `rewards`, `loot_boxes`, `season_passes`, and `cosmetics` atomically inside a transaction before removing the parent record.
- **Working DR CLIs & fresh-DB restores.** Root `backup:*` and `org:*` scripts now execute cleanly via `@gami/api`'s installed `tsx`, close database pools cleanly on exit, replace the old `org-data-cli.ts` stub with real export/import service calls, and add `pnpm backup:restore --file <path>` support for restoring onto a freshly migrated empty database (documented in [the disaster recovery guide](/docs/disaster-recovery/)).
- **Native `linux/arm64` builds & tighter CI.** Release images now build natively on `ubuntu-latest` (`linux/amd64`) and `ubuntu-24.04-arm` (`linux/arm64`) and merge manifests with `docker buildx imagetools create`, eliminating QEMU `SIGILL` crashes. Trivy scans now gate on `HIGH,CRITICAL` with SARIF uploads, `website.yml` passes expressions via `env:`, and npm OIDC publishing runs natively on Node 24.

## 📦 `@gami.fied/sdk` 1.3.5 fixes

`@gami.fied/sdk`, `@gami.fied/react`, and `@gami.fied/elements` are all aligned on `1.3.5`:

- **Preserved error details.** `HttpClient` preserves `error.code` and nested `error.details` across `409` and all non-2xx responses.
- **Safe retry forwarding.** `store.redeem()`, `mechanics.openBox()`, `me.redeem()`, and `me.openBox()` forward `idempotencyKey` onto request options so idempotent retries work reliably.
- **Public `AbortSignal` & Node 18 compatibility.** Public resource methods expose optional `signal?: AbortSignal`, and Node 19+/20+-only APIs (`AbortSignal.any`, `URLSearchParams.size`) have been replaced with Node 18-compatible helpers.
- **Safer URLs, cleaner SSE & batch helpers.** Dynamic path segments are encoded with `encodeURIComponent()`, SSE streams cancel non-2xx bodies, clear backoff timers on `close()`, and handle split `\r\n` chunks cleanly, and `events` adds `events.track({ wait: true })` and `events.trackBatch()`.

## Upgrading

Pull the `1.3.5` server images (or set `GAMI_VERSION=1.3.5`) and run `docker compose up -d`. This is a drop-in upgrade with zero database migrations and no `.env` changes required — full details are in the [changelog](/changelog/).
