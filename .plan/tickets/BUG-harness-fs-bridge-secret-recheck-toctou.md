<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: Harness fs bridge secret recheck TOCTOU

**Status:** Done
**Priority:** medium
**Effort:** Small
**Epic:** epic-security-sandboxing
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

The read/write bridges in src/integrations/harness/runtime.ts now re-apply resolveWithinScope and isSecretBasename immediately before open/write, but a symlink can still flip between the check and the syscall. Full closure needs openat2 with RESOLVE_BENEATH (or a platform equivalent) so the opened descriptor is confined. Add a test that races the symlink swap where the platform permits.

**Context:**

Implemented + verified in worktree `tree/codegen-wave-1205` (round-2 worker w-fs-toctou, uncommitted, no finalize): descriptor-bound post-open recheck via /proc/self/fd plus non-destructive write open (r+/wx); two deterministic post-open-recheck tests (in-root secret link refused on read+write with secret untouched; dangling outside link refused, nothing created). Verified: 87 pass / 0 fail across the 10 assigned suites; full harness-dir run 621 pass / 0 fail, runtime.ts 89.89% line (above the 80 floor). Residual uncovered branches are the non-Linux /proc fallback (untestable on Linux) and the race-only escape-refuse draw. Landing: apply the worktree src plus this ticket state via the wave finalize path, run the gates, then tick Tests passing.

**Acceptance Criteria:**

- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated

**Resolution:** Hardened fs bridge via openat2 `RESOLVE_BENEATH` (`src/integrations/harness/fs-openat2.ts`); the descriptor-bound post-open recheck keeps scope and secret-basename checks ahead of any read/write. Verified 2026-12-19 in `tree/verify-closure-1219`: `bun test` on `runtime-fs-openat2.test.ts`, `runtime-fs-reader.test.ts` and `runtime-fs-toctou.test.ts` = 30 pass / 0 fail.
