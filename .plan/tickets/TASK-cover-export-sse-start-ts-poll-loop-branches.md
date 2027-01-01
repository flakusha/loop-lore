<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Cover export-sse start.ts poll-loop branches

**Status:** In Progress
**Priority:** medium
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Raise `src/routes/export-sse/start.ts` from 76.9% (93/121) to the 80% diff-scoped floor and delete the `routes:src/routes/export-sse/start.ts` waiver (floor 76) added for the fix-asset-urls-v1 lane.

Uncovered branches (lcov, check-gate run .tmp/run-1316133-mvx3h889): `!userId` 401 (lines 45-48 — unreachable in solo-mode test env, resolveUserIdFromRequest falls back to the demo identity and returns 200); background catch `log()?.error` (69-74); log helper (18-22); poll-loop missing-job teardown (116-118), safeEnqueue/close early-returns (99, 105, 108-109, 117, 135), failed-event frame (148-153, 155).

Candidate approaches: (a) injection seam for a failing processExport so the live stream emits the failed terminal frame (the live void processor wins the race against registry-flip attempts); (b) mock.module-gated strict suite (STRICTLY_ISOLATED, same pattern as generate-route coverage suites). Constraint: mock.module doubles are process-global/first-wins — must be describeOrSkipStrict-gated, never in the shared check-gate process.

**Context:**

Waiver filed for the fix-asset-urls-v1 lane: a one-line downloadUrl versioning (`/api/export/download/` → `/api/v1/export/download/`) pulled the file into the diff-scoped per-file floor, exposing pre-existing debt. The lane's sseData-framing contract test pins the failed-event payload shape but executes zero start.ts branches.

**Acceptance Criteria:**

- [x] poll-loop failed branch covered by a live-stream test (not sseData framing)
- [x] start.ts >= 80% under the diff-scoped gate; waiver entry deleted
- [ ] `bun run check` coverage gate green for the file

## Status Notes

Seam: two optional, behavior-preserving HandlerOpts fields on the startRoutes factory — `processExport` (injectable export runner, defaults to the real jobs-module pipeline) and `pollMs` (poll tick, defaults to 100). No mock.module: the suite uses the real jobs map/sseData and drives the live ReadableStream by awaiting stream reads; the only real-timer wait is a bounded 30 ms window in the client-disconnect test (the 5 ms seam tick cannot be stepped without a fake-timer harness). `mock.module` was therefore never needed, so no describeOrSkipStrict gate applies.

Measured coverage (bun test --coverage --coverage-reporter=lcov over src/routes/export-sse/, 33 tests pass / 0 fail): start.ts LF 122 / LH 116 = 95.0% lines. Remaining uncovered lines are the `!userId` 401 branch (unreachable in the solo-mode test env, per the ticket premise) and the `if (closed)` early-return in poll() that needs a tick between teardown and clearInterval. Waiver entry `routes:src/routes/export-sse/start.ts` deleted from scripts/check/coverage/waivers.mjs; the stale gate-pass comment block above it went with it.

Files: src/routes/export-sse/start.test.ts (new, 4 tests), src/routes/export-sse/start.ts + types.ts (seam only), scripts/check/coverage/waivers.mjs (entry removed).
