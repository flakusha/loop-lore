<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness: explicit fetch before agent worktree spawn

**Status:** In Progress
**Priority:** Medium
**Effort:** Small
**Epic:** epic-harness-integration
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

`gitWorktreeAdd` assumes the base ref already resolves locally; a missing base fails the spawn with no recovery attempt. Add an explicit fetch-then-retry step in `src/agent/api/worktree.ts` — the repo's own fetch, in-process, no giwt dependency — and document the two-track reality (harness raw-git spawn vs giwt managed VCS) in the external-tools prompt section.

**Context:**

Verified 2026-12-03: the harness shells raw `git worktree add/remove` through an injectable seam and never spawns giwt for VCS (giwt is consumed only as a plan-artifact library). giwt itself ships no clone/pull/push/fetch commands — network sync is out of band on both tracks. So a harness spawn against a base that exists remotely but not locally fails today where one `git fetch` would fix it. Keep the ladder: resolve-check → fetch → retry → actionable failure; no new seam, no giwt CLI call.

**Acceptance Criteria:**

- [x] Before `worktree add`, resolve the base with `git rev-parse --verify`; on failure, fetch the repo's configured remote, then retry once. — `src/agent/api/worktree.ts:108-142` (`ensureBaseResolvable` called from `gitWorktreeAdd`)
- [x] Still unresolvable after fetch: fail closed with an actionable message (remote name + base ref), no partial worktree left behind. — `src/agent/api/worktree.ts:115-129` (404 `base_unresolvable`, thrown before any `worktree add`)
- [x] Fetch failures (offline, unknown remote) surface as-is; no masking, no retries beyond the single fetch. — `src/agent/api/worktree.ts:109-129` fetch detail rides the error verbatim; exactly one fetch in the ladder
- [x] Document the two-track reality (harness raw-git spawn vs giwt managed VCS, push operator-owned on both) in one paragraph in the external-tools prompt section. — `src/assistant/prompt/sections/external-tools.ts:31`
- [ ] Unit tests: base-present (no fetch spawned), base-missing-then-found (one fetch), base-missing-after-fetch (clean failure, no leftover directory). — WRITTEN, NOT YET RUN: `src/agent/api/worktree.test.ts:294-490` (four cases: no-fetch-on-present-base, one fetch of the configured remote, unresolvable-after-fetch fail-closed, fetch-failure surfacing); must run before landing (operator no-tests directive 2026-12-03).

## Related Files

- `src/agent/api/worktree.ts` (`gitWorktreeAdd` — resolve/fetch/retry)

git issue: f8aea37


**Related:** `.tmp/research/vcs-support-giwt-lolo-parity-2026-12-03.md` (§2), `epic-harness-integration.md`
