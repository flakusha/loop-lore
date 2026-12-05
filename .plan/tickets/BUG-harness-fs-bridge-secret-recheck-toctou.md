<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: Harness fs bridge secret recheck TOCTOU

**Status:** in_progress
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
- [ ] Tests passing
- [x] Documentation updated
