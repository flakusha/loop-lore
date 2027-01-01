<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Emotion catalog endpoint

**Status:** Done
**Priority:** Medium
**Effort:** Small
**Epic:** epic-emotion-avatar-message-binding
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Read-only GET endpoint exposing the emotions catalog (`5898fba14`, on the unlanded `next-wave-1224a` branch at filing).

**Context:**

Filed by the 2026-12-24 plan reconciliation (A7, Cluster N). `5898fba14` verified NOT a dev ancestor 2026-12-24. Dedupe check: no existing emotion-catalog ticket found. Lands with the `next-wave-1224a` stack; actualization tracked by `TASK-next-wave-1224a-landing-actualization`. Git issue `654a4ae`.

**Acceptance Criteria:**

- [x] Read-only emotions catalog endpoint available on dev after `next-wave-1224a` lands
- [x] Endpoint covered by tests at landing

**Resolution:**

Shipped on dev by `4fd80f937` (feat(emotions): add read-only emotion catalog endpoint), registered in `src/routes/character-emotion-avatars.ts:331-340` as `GET /api/v1/emotions/catalog` under `withUserAuth` returning `resolveEmotionCatalog()`; `GET /api/v1/emotions/types` at `src/routes/character-emotion-avatars.ts:316-329`. API reference entry `docs/reference/api.md:656`. Coverage: `src/routes/emotion-catalog.test.ts` (401 unauthenticated, 200 shape — 18 catalog entries, labels/intents/defaultForBatch/enabled, defaultForBatch set equals DEFAULT_EMOTIONS; `/emotions/types` 200). Verified on worktree base dev `27d386763` 2026-12-29; scoped `plan:validate --diff-base HEAD` gates tickets/links/spdx/naming/status-vocab OK.
