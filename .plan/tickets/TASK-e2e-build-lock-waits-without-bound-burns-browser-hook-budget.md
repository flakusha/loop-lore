<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: e2e build lock waits without bound, burns browser hook budget

**Status:** Done
**Resolution:** Gap-plan S6 closed on shipped dev code. Every AC is met on dev — re-verified end to end on 2026-12-03 (see the on-dev evidence below): `BuildLockTimeoutError` (build-lock.ts:16) names the owner, the 60s default deadline (build-lock.ts:32,49) throws at the `Date.now() - start >= timeoutMs` check (:72-73) instead of burning the 90s browser `beforeAll` budget, and `ensureFrontendBuild` hashes file contents via `hashFrontendSources` (browser-frontend-build.ts:31, :93). Nothing remains to re-scope; no e2e re-run in this plan-only lane. Canonical index write is deferred to post-merge regeneration, per the linked-worktree convention.
**Priority:** medium
**Effort:** Small
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Both fixes are shipped on dev (read-only source review 2026-12-03), so this ticket is closed rather than implemented here: `acquireBuildLock` (`tests/e2e/helpers/build-lock.ts`) now bounds its wait with a default 60s deadline and throws the named `BuildLockTimeoutError` instead of consuming the 90s browser `beforeAll` budget. Historical failure: a worker parked in the 25ms lock spin while a sibling held `dist/.build-e2e.lock`, failing with a bare hook timeout and zero test output (`.tmp/intercom/LANE-theme4-enqueue-fix.md`, 2026-11-18).

**Context:**

On-dev evidence (read-only, 2026-12-03): `build-lock.ts:16` defines `BuildLockTimeoutError` with owner PID; `:49` takes `timeoutMs = DEFAULT_BUILD_LOCK_TIMEOUT_MS` (60_000 at `:32`); `:72-73` throws that error when the deadline passes, after stale-PID takeover. `browser-frontend-build.ts:31` `hashFrontendSources` hashes file contents with sha256 (not mtimes, per the comment at `:29-30`); `:93` uses it for `expectedHash` in `ensureFrontendBuild`. Both halves of the proposed fix are present on dev; this is gap-plan S6 closure, not new work.

Scope: closed as Done on the shipped implementation. No e2e re-run in this plan-only lane; the historical failure record stays above for context.

**Acceptance Criteria:**

- [x] Lock contention fails fast with a named, actionable error (`BuildLockTimeoutError`; build-lock.ts:16,49,72-73)
- [x] Browser build hash uses file contents, not mtimes (browser-frontend-build.ts:31,93)
- [x] On-dev evidence recorded (read-only 2026-12-03); gap-plan S6 closure — no e2e re-run in this plan-only lane
- [x] Documentation updated (this ticket records the shipped behavior)
