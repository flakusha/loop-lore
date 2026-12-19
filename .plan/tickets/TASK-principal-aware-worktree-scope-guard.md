<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Principal-aware worktree scope guard

**Status:** Done
**Priority:** high
**Effort:** Medium
**Epic:** epic-harness-rsi-repo-access
**Tags:** rsi, scope-guard, security
**Depends on:** `TASK-rsi-scope-resolver-per-principal-kind`
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability
**Progress (2026-12-12):** principal-scope wiring + `toolsForWorktree` write gating implemented in sibling `harness-next-1212` @121881f23 (pending landing); this lane adds write-tool `minRole: member` (guest denied `ctx_call`/`sandbox_run`/`ast_grep_rewrite` even with `allowWrite`) and `ast_grep_search`/`ast_grep_rewrite` in `toolsForWorktree`. AC boxes tick when 121881f23 lands.

**Progress (2026-12-19):** dependency `TASK-rsi-scope-resolver-per-principal-kind`
is now available: `ScopeGuardInput` carries the server-resolved `principal` and
`assertParamsWithinScope` selects its root through repo-access
`resolveScopeRoot` (git toplevel when absent). Tests in
`src/harness/worktree-scope.test.ts` cover per-kind roots, a param-supplied
principal being ignored, and the no-principal fallback.

**Summary:**

Make assertParamsWithinScope accept a SERVER-ISSUED principal (amendment A1) and resolve root via the resolver instead of always git toplevel. Trust boundary: the principal is resolved server-side at the auth seam; tool params and chat context can never assert kind.
AC: a param-supplied principal is ignored; default (no principal) behavior unchanged (git toplevel) for back-compat; escape still denied per kind in tests.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] A param-supplied principal is ignored
- [x] Default (no principal) behavior unchanged (git toplevel) for back-compat
- [x] Escape still denied per kind in tests

## Resolution

Closed 2026-12-19 (lane `rsi-scope-resolver-1219`, operator decision 9a).
`ScopeGuardInput` carries the server-resolved `principal`
(`src/harness/worktree-scope.ts`) and `assertParamsWithinScope` selects the
root through repo-access `resolveScopeRoot` (git toplevel when absent). Tests
in `src/harness/worktree-scope.test.ts` cover each principal kind, the
param-supplied principal being ignored, and the no-principal fallback: 57
pass / 0 fail across the guard and resolver suites.
