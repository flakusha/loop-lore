<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness fresh-session entrypoint doc

**Status:** Not Started

**Git Issue:** none — decision pending, see TASK-harness-git-issue-registry-push-or-drop
**Priority:** Low
**Effort:** Small
**Epic:** epic-harness-integration
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

One short doc naming the fresh-session discovery sequence (receipt → `giwt ledger` → intercom claimed lanes → `.plan/tickets` → `git status`) so a new agent stops re-deriving it from AGENTS.md fragments.

**Context:**

Verified 2026-12-03 (parent research §3.1): AGENTS.md documents the pieces (intercom conventions, ledger, receipt, plan substrate) but not the order. Scouts re-derive it every wave; the addendum-tracking census shows what each surface actually contains (claimed vs hand-written lanes, dead legacy dir, machine-local issue registry). A single entrypoint page removes the guesswork and stays valid across the board-source-of-truth and sync-posture outcomes.

**Acceptance Criteria:**

- [ ] New doc (location: alongside the intercom skill or `docs/ops/`) with the ordered sequence, one line per surface stating what it answers and what it cannot answer (e.g. legacy dir unreachable, issue hashes machine-local until the push-or-drop ticket lands).
- [ ] Linked from `.agents/skills/` intercom/loop-lore entry points (whichever owns lane claims).
- [ ] markdownlint clean (`bun run md:lint` scope if covered, else `markdownlint-cli2` on the file).

**Related:** `.tmp/research/harness-capabilities-pre-promotion-2026-12-03.md` (§3), `.tmp/research/harness-capabilities-pre-promotion-2026-12-03-addendum-tracking.md`, `TASK-harness-intercom-board-source-of-truth`, `epic-harness-integration.md`
