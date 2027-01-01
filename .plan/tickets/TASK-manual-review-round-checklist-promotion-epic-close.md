<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Add manual review-round checklist for promotion/epic-close

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-release-010.md

**Summary:**

Add a manual, ship-ledger-backed checklist for promotion/epic-close decisions so implemented work is not mistaken for shipped, and grading/autoroute promotion requires real evidence.

**Context:**

Post-finalization planning ticket filed from 2026-12-05 research drafts. No implementation landed in this ticket. Worktree/branch evidence is cited from local 1205 research/finalization notes; dev containment is unproven until finalized.

**Problem / why now:**

Finalize/closeout evidence is scattered across FIXED notes, git containment, ticket Resolution blocks, and issue state. The gap review requires a repeatable checklist before "promote to autoroute" / epic-close decisions so "implemented" is not mistaken for "shipped" and grading/autoroute promotion is not based on unlanded work.

**Evidence (file:line):**

- Checklist need/proposal: `.tmp/research/model-grading-autorouting-gaps-2026-12-05.md` §4.3.
- Promotions matrix shows P1/P2/P3/P7 as "implemented in worktree, not shipped" while docs can read like progress (`.tmp/research/model-grading-autorouting-promotions-2026-12-05.md` §1; gap doc §2).
- Current repo pattern already uses manual FIXED notes (`.tmp/intercom/FIXED-*.md`) and giwt/plan validation, but no promotion gate checklist.

**Proposed change (minimal):**


git issue: 6888a4b

- Add `.plan/release/review-round-checklist.md` with a manual checklist for promotion/epic-close: identity; implementation refs; `git branch --contains`/containment; finalize run id; push/tag; ticket Status/Resolution parity; issue state; post-ship defect scan; grading/autoroute promotion gate; ship-ledger append/update.
- Include copy-pastable commands (git contains, log, rg for fix commits) and "stop conditions" (no promote when not shipped; no promote when join confidence unknown; no zero-fill missing metrics).
- Optionally add a tiny `scripts/` helper later only if manual flow proves noisy; v1 is checklist-only.

**Files likely touched:**

- `.plan/release/review-round-checklist.md` (new)
- `.plan/release/ship-ledger.md` cross-link (if ticket 1 lands)

**Acceptance Criteria:**

- [ ] Checklist covers implemented / landed-dev / finalized / pushed / tagged distinctions with evidence required for each.
- [ ] Checklist requires `git branch --contains <sha>` (or equivalent containment proof) before claiming shipped.
- [ ] Checklist requires ticket/issue parity check and a post-ship defect scan for same files/symbols.
- [ ] Checklist includes an explicit grading/autoroute promotion gate: shipped evidence present, feature flag/kill-switch off by default, unknown/low-confidence => no-op, missing!=zero, hard gates unchanged.
- [ ] Manual-first; no new required CI gate unless explicitly promoted later.

**Verification:**

- Dry-run the checklist against `model-grading-controls-1205` (expected: implemented-not-landed, no promote) and one landed commit (`43ef3be5c` or `6b35b16d2`) to confirm pass/fail behavior.

**Risks / anti-goals:**

- Risk: checklist rot. Mitigation: keep it short and tied to ship-ledger fields.
- Anti-goal: no workflow engine / dashboard / bot; no blocking automation by default.

**Dependencies:**

- Depends on `TASK-ship-ledger-jsonl-implemented-shipped-post-ship.md` for the writeback target (can be drafted in parallel, but should reference the same schema).

**Default-off / kill-switch / privacy:**

N/A. Checklist must instruct reviewers not to paste raw prompts/content/secrets into ledger/evidence.

**Caveats:** TOCTOU: checklist is manual evidence capture at a point in time. Security: no secrets/prompts/content in evidence. Authorization: maintainer/reviewer action. Parallelism: append-only ledger writeback. Partial failure: incomplete checklist means not promotable. Rollback: revert doc. Stale state: re-run before promotion. Data races: none. Idempotency: rerunnable. Observability: checklist output recorded in ledger/review notes.

**Do not build:**

No workflow engine, no dashboard, no bot, no required CI gate by default.

**Source / Related:**

- `.tmp/research/ticket-drafts-model-grading-gap2-and-fixups-2026-12-05.md` (2)
- `.tmp/research/model-grading-autorouting-gaps-2026-12-05.md` §4.3
