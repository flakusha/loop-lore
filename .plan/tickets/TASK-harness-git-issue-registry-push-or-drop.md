<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness git-issue registry push or drop

**Status:** Not Started

**Priority:** Medium
**Effort:** Small
**Epic:** epic-harness-integration
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Decision + implementation, either/or: push the `refs/issues/*` registry to origin so committed `git_issue` hashes resolve everywhere, or stop committing hashes that only resolve on the machine that created them. No third state.

**Context:**

Verified 2026-12-03 (addendum-tracking): the git-issue registry is machine-local — 33 loose refs + 5,098 packed refs, **0 `refs/issues` on origin** — yet 4,748/4,763 index entries carry a `git_issue` hash. Hashes are committed (index.json is tracked); the objects they name are not pushed. Every fresh clone / sibling worktree inherits unresolvable hashes. Either answer is safe, the current split is not: push makes `giwt show`/sync work cross-machine; drop makes the index self-contained.

Update 2026-12-03 (orphan-wire-1203): 23 LOCAL `refs/issues/*` now exist — 22 tickets plus `epic-state-folder-db-maintenance` — created by pinned `sync --fix --import`; `giwt issues --all --json` verified 23/23 resolve with matching extids (full hash-to-extid table in `.tmp/intercom/FIXED-orphan-wire-1203.md`). No push, tag or remote mutation was performed. The decision is narrowed to the push half: the refs are ready locally, and pushing to origin remains operator-gated; dropping hashes remains the alternative.

Update 2026-12-05 (w1-issue-registry-1205): the Direction-A gap is closed on dev — `jq` over `.plan/tickets/index.json` finds **0** rows without `git_issue` (4,790 rows), and `bun run plan:sync` reports `0 fixed, 0 remaining` with `No importable tickets` / `No missing git_issue links`. No stub ticket was needed and none was created: all 27 open foreign/orphan issues are already accounted for.

- **15 `TASK-*` issues** whose ticket `.md` lives in an unlanded worktree (`tree/ast-grep-cli-ticket-1204`, `tree/shared-lsp-ast-tickets-1204`, `tree/auto-allow-resolved-recheck-1204`, `tree/feat-harness-thread-principal-1203`, `tree/model-dispatch-overrides-1205`, `tree/model-grading-controls-1205`). They resolve themselves when those trees land; stubbing here would duplicate them.
- **12 `IDEA-*` issues** whose `.md` already exists under `.plan/tickets/` but is invisible to sync: the `.md` scanner regex omits `IDEA` (`node_modules/giwt/src/tickets/sync-index.ts:119`) while `parseTicketExtid` accepts it (`node_modules/giwt/src/tickets/sync-registry.ts:36-50`), so those issues read as ticket-shaped-but-foreign permanently. Minimal fix is adding `IDEA` to that regex upstream in giwt — not a repo-side change.
- **3 issues with no TYPE-extid** — `4b98a25` "TASK: Export production MiniMax H3 workflow JSONs", `dfbf20e` "FEAT: Background Removal — Matting Backends + Alpha Serving", `8be84a7` "Visual Novel mode frontend implementation". Operator decision: a stub can only bind once the issue title carries a `TYPE-slug` extid, and retitling shared refs is out of scope here.

Do **not** close the residual with `giwt sync --fix --import-back`: it writes `${extid}.md` (`node_modules/giwt/src/tickets/sync-fix-issues.ts:124`), which would duplicate the existing lowercase `IDEA-*.md` files and would import the 15 worktree-owned issues. Push-vs-drop is unchanged and still operator-gated.

**Acceptance Criteria:**

- [ ] Decision recorded in the ticket: push-registry vs drop-hashes, with the fetch/push mechanics (refspec, auth, who pushes when) or the index-format change spelled out.
- [ ] Implemented: with operator authorization, `git ls-remote origin` shows `refs/issues/*` (23 local refs from this lane are ready to push), or index entries carry no `git_issue` hash and sync/validate pass without them (drop path).
- [ ] `bun run plan:sync` and `plan:validate` green on a fresh worktree under either outcome.
- [ ] `bun run check` green.
- [x] Local-ref inventory recorded: 23 local issues created and verified 23/23 by `giwt issues --all --json`; no push performed.

**Related:** `.tmp/research/harness-capabilities-pre-promotion-2026-12-03-addendum-tracking.md`, `TASK-plan-index-orphan-phantom-cleanup` (neighbor cleanup — coordinate, do not duplicate), `epic-harness-integration.md`


git issue: e574fba
