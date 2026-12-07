---
title: 'Gami.Fied 1.3.2: a smoother first install'
description: Clean first-run logs, a worker that waits for Redis before running cleanup, a live quick-start checklist, and a tidier env template.
date: 2026-11-29
tags: [release]
draft: false
---

1.3.2 came straight from installing Gami.Fied from scratch the way a newcomer does — following the quick start on a clean machine and catching every rough edge in the first five minutes. 🚀

Nothing breaks in your app, and there are no database migrations.

## ⏳ A worker that waits until Redis is ready

On a fresh start, the worker used to fire its first heartbeat and retention cleanup before the Redis stream connection was writable. Both logged `"Stream isn't writeable"`, and any expired data had to wait six hours for the next retention pass.

Now the worker waits for Redis to be ready before sending its first heartbeat or running cleanup, so startups are clean and the first retention pass actually runs on boot.

## 🤫 Quieter migration logs

First-time database migrations emit PostgreSQL notices such as `"column already exists, skipping"`. Previously those printed as raw objects in stdout, looking like errors to anyone watching container logs during setup. They now go to debug logs where they belong.

## ✅ Live quick-start checklist and cleaner Player view

- **Overview updates live.** When you create an API key inside the dashboard quick start, the setup checklist and summary counters now update right away instead of still saying `"Next: Create an API key"` until a page reload.
- **Two-column Player view.** Cards on a user's **Player view** tab now stack independently in two columns, so a short card no longer leaves awkward vertical whitespace beside a taller one.

## 📄 A tidier env template and clearer token scope docs

- **`env.example` stays focused.** We trimmed settings that Docker Compose already wires up (`DATABASE_URL`, `REDIS_URL`, `REDIS_HOST`, `REDIS_PORT`) along with example `SMTP_*` values that could accidentally point containers at `smtp.example.com`. `PLATFORM_BOOTSTRAP_SECRET` is clearly marked as required, matching Compose.
- **Explicit `users:write` note.** The README, [SDK guide](/docs/sdk/), and [player token security guide](/docs/player-token-security/) now call out that minting player tokens requires an API key with the `users:write` scope (the quick-start key only sends events).
- **Updated example.** The Habit Quest example app now uses `@gami.fied/sdk` 1.3.1.

## Upgrading

Change your image tags to `1.3.2` (or set `GAMI_VERSION=1.3.2`) and run `docker compose up -d`. There are no database migrations and no new required settings — and if you started from an older `.env`, you can safely drop any unused `DATABASE_URL`, `REDIS_*`, or placeholder `SMTP_*` lines. The [changelog](/changelog/) has the full release notes.
