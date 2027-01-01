<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# FEAT: pwa-manifest-offline-shell

**Status:** Not Started
**Priority:** Medium
**Effort:** Medium
**Epic:** epic-accessibility-input
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Serve manifest.json + theme-color/apple-touch-icon from layout; vanilla sw.js caching app shell (CSS/JS/layout) cache-first + /dynamic/* network-first with offline fallback page. No Workbox, no new dep. Owner epic: epic-accessibility-input (extends Phase 2 responsive track). Anchors: src/views/layout.html:8 + :39; src/frontend/alpine/notifications.ts (SSE + 15s poll, no SW/Push); no manifest.json/sw.js in repo (new surface). Refs: https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable; https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Offline_and_background_operation. Acceptance: MDN installability checklist passes; airplane-mode reload renders shell + fallback; desktop byte-identical; bun test for manifest route + SW allowlist. DEFER: Workbox, FCM wiring. Source: mobile-gap research 2026-10-29.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated

**Premise correction (2026-12-16, lane B, vs dev 6316cec5d):** the Summary premise "no manifest.json/sw.js in repo (new surface)" is stale — manifest + service worker shipped via the PWA offline-survival slice (`TASK-pwa-cached-shell-plus-send-queue-offline-survival-slice`: `src/public/manifest.webmanifest`, `src/frontend/pwa/sw.ts` + `sw-strategy.ts`, linked from `src/views/layout.html`). Correction to the audit note: the manifest is **not** iconless as shipped today — it declares 192/512 PNG icons (any + maskable) at `src/public/manifest.webmanifest:11-16`, the PNG files exist under `src/public/img/app-icon-*.png`, layout links an apple-touch-icon, and `src/frontend/pwa/manifest.test.ts` verifies every declared icon resolves with matching IHDR size. What remains unverified / not fully met: the full MDN installability checklist in a real browser (install prompt under a secure context), airplane-mode reload as an end-to-end browser check owned by the sister slice, and the "desktop byte-identical" claim. Status intentionally unchanged (premise-correction only); no ACs ticked.
