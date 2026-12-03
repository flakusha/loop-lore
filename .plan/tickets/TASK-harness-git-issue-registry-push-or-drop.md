<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness git-issue registry push or drop

**Status:** Not Started

**Git Issue:** none — decision pending, see TASK-harness-git-issue-registry-push-or-drop
**Priority:** Medium
**Effort:** Small
**Epic:** epic-harness-integration
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Decision + implementation, either/or: push the `refs/issues/*` registry to origin so committed `git_issue` hashes resolve everywhere, or stop committing hashes that only resolve on the machine that created them. No third state.

**Context:**

Verified 2026-12-03 (addendum-tracking): the git-issue registry is machine-local — 33 loose refs + 5,098 packed refs, **0 `refs/issues` on origin** — yet 4,748/4,763 index entries carry a `git_issue` hash. Hashes are committed (index.json is tracked); the objects they name are not pushed. Every fresh clone / sibling worktree inherits unresolvable hashes. Either answer is safe, the current split is not: push makes `giwt show`/sync work cross-machine; drop makes the index self-contained.

**Acceptance Criteria:**

- [ ] Decision recorded in the ticket: push-registry vs drop-hashes, with the fetch/push mechanics (refspec, auth, who pushes when) or the index-format change spelled out.
- [ ] Implemented: `git ls-remote origin` shows `refs/issues/*` (push path), or index entries carry no `git_issue` hash and sync/validate pass without them (drop path).
- [ ] `bun run plan:sync` and `plan:validate` green on a fresh worktree under either outcome.
- [ ] `bun run check` green.

**Related:** `.tmp/research/harness-capabilities-pre-promotion-2026-12-03-addendum-tracking.md`, `TASK-plan-index-orphan-phantom-cleanup` (neighbor cleanup — coordinate, do not duplicate), `epic-harness-integration.md`
