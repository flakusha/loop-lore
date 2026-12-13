<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# Offline use and the PWA shell

Loop Lore's web UI is a thin client over `/api/v1` + SSE, and it ships a
service-worker shell so a phone can install it and survive a dead network. The
shell caches only public static assets; the offline send outbox keeps chat
messages that fail while the network is down. This guide covers what is
cached, what works offline, how to reset the cache, and the common failure
modes.

## What the service worker caches

The worker is served at `/sw.js` and registered on window load
(`src/frontend/pwa/register.ts`). Its cache is named `loop-lore-shell-<version>`
(`CACHE_NAME_PREFIX` + `SW_CACHE_VERSION` in `src/frontend/pwa/sw-strategy.ts`).

- **Precached at install**: the layout CSS files, `favicon.svg`,
  `manifest.webmanifest` and `offline.html` (the exact list is
  `PRECACHE_URLS`).
- **Cached on first fetch**: the hashed root bundles (`alpine-init`,
  `chat-vendor`, `pages`, `locale-init`) and public assets under `/css/`,
  `/img/`, `/locales/` and `/components/` with a cacheable extension (CSS, JS,
  SVG, PNG/JPG/WebP/ICO, fonts, JSON).
- **Strategy**: cache-first for that shell allowlist. A cached copy wins; a
  miss is fetched and stored.

## What it never caches

- `/api/*` — network-only, not even intercepted. Every REST call and the SSE
  stream go straight to the server.
- `/views/*` HTML (and every top-level navigation) — network-first, and the
  response is **never** written to Cache Storage because it is authenticated
  content.
- Non-GET requests, cross-origin requests and `/sw.js` itself pass through
  untouched.

No authenticated response, secret or chat content is ever stored in the
service-worker cache.

## What works offline

- **The shell**: the cached CSS/JS/icons keep an already-open page rendering,
  and the offline fallback page is available for navigation.
- **Queued chat sends**: a send that fails with a network-class error is kept
  in the outbox (`localStorage` key `ll-outbox-v1`) instead of being lost.
  - Entries are a **FIFO** and carry the exact serialized POST body (already
    encrypted when the chat is encrypted) plus the send's **idempotency key**.
    The server's message intake coalesces on that key (unique index from
    migration 045), so a replay after a partial success returns the original
    message id instead of creating a duplicate.
  - Drain policy: `2xx` removes the entry; `4xx` drops only that entry
    (poison); `5xx` counts an attempt (capped at 3) and keeps the entry
    queued — a server-side failure never drops the message. Crossing the cap
    surfaces the entry once (a toast) and the round moves on. A network-class
    error keeps the entry and pauses the round, so entries can queue
    indefinitely while offline.
  - The round is single-flighted: concurrent triggers share one pass, and an
    entry enqueued mid-round is picked up by the next trigger.
  - A drain starts on the page's `online` event; the service worker also
    nudges open clients to drain when network returns shortly after a
    fallback (60-second window).
- **Outbox badge**: the badge count is the queue depth. Opening it lists each
  pending entry and allows per-entry discard behind a confirm dialog.

Nothing else works offline: opening a new view while disconnected shows the
offline page, not the app.

## The offline fallback page

`src/public/offline.html` is precached and self-contained (inline CSS, no
scripts, no server-rendered content). For a top-level navigation the worker
races the network against a 5-second timeout; on failure or timeout it serves
this page with a Retry button. htmx fragment requests are not navigations, so
they get a plain `503 Offline` text response instead.

## Resetting the service-worker cache

The worker skips waiting and claims open clients on activate, and activation
purges every `loop-lore-shell-*` cache whose version differs from the current
one. To force a refresh:

1. There is no version to bump: `SW_CACHE_VERSION` is derived at frontend
   build time from the precached file contents (`deriveSwCacheVersion` in
   `src/frontend/pwa/sw-strategy.ts`, stamped into `sw.js` by
   `scripts/build-frontend.mjs`). Change any precached file or
   `PRECACHE_URLS`, rebuild the frontend, and reload — activation purges
   the old cache.
2. Or, in the browser: DevTools → Application → Service Workers →
   **Unregister**, then Application → Cache Storage → delete the
   `loop-lore-shell-*` entries, and reload. "Update on reload" in the same
   panel is handy while developing.
3. A hard reload or "Clear site data" also works when you do not care about
   drafts or the outbox (both live in `localStorage`, not Cache Storage).

## Troubleshooting

### No install prompt

An installable PWA needs a manifest served over HTTPS (or localhost) with a
`start_url` inside its `scope`, `display: standalone`, and **192x192 and
512x512 icons**. The icons and their manifest entries are shipped by the PWA
icons work (`src/public/img/app-icon-192.png`, `app-icon-512.png`, plus an
apple-touch-icon for iOS); if your deployment predates that change, the
manifest has no `icons` array and Chromium will not offer to install.

### Badge shows entries that never drain

Check the server first: a `5xx` counts an attempt and keeps the entry queued
(after three attempts the entry is surfaced once and the round moves on), and
a `4xx` drops it immediately as poison. A network-class failure keeps it
queued forever by design. The pending list shows the queued entries and lets
you discard a stuck one manually.

### The offline page appears while the server is up

The view navigation hit the 5-second network timeout. Reload once the server
responds; the cache is not stale, the network was just slow.

### A deploy does not show up

The old shell is still cached. Rebuild the frontend (the cache version is
derived from the precached contents, so a shell change yields a new one),
or unregister the worker in DevTools as above.
