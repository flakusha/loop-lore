<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Add post-ship defect cross-reference rule (feeds grading/autoroute review rounds)

**Status:** Not Started
**Priority:** low
**Effort:** Small
**Epic:** epic-release-010.md

**Summary:**

Define a manual rule for linking post-ship bugfixes back to shipped claims in the ship-ledger and review rounds, so shipped-but-fixed regressions feed grading/autoroute promotion decisions.

**Context:**

Post-finalization planning ticket filed from 2026-12-05 research drafts. No implementation landed in this ticket. Worktree/branch evidence is cited from local 1205 research/finalization notes; dev containment is unproven until finalized.

**Problem / why now:**

"Shipped" claims are currently not linked to later bugfixes. That hides regressions and prevents grading/autoroute review rounds from learning "this claim shipped but needed post-ship fixes" (Gap 2.3). Without a rule, the ship-ledger can record initial landing but loses the feedback loop.

**Evidence (file:line):**

- Gap doc §4.1/§4.3: post-ship defect definition and review-round defect scan.
- Real examples: promotion bundle `6b35b16d2` followed by fix commits `b02607377`, `bfba48bad`, `cf5f35abc`, `ada6e1b7c`, `267e08170` (same area, post-bundle hardening). `c3684bdd0`/`befb6b9f4`/`59ac9714b` are post-landed hardening fixes in adjacent shipped features (`git log --oneline -30`).
- Existing artifact pattern: FIXED notes under `.tmp/intercom/FIXED-*.md`; ticket Resolution blocks (e.g. `TASK-wire-scenario-into-model-role-autoroute.md`).

**Proposed change (minimal):**


git issue: ec37dd3

- Define a defect-link rule in `.plan/release/ship-ledger.md` (or the ticket-1 schema note): when a `fix`/`BUG`/follow-up commit or ticket touches files/symbols from a shipped claim, append a `post_ship_defects[]` entry referencing `claim`, `defect_ticket/issue/commit`, `severity`, `found_after` (`dev|finalize|push|tag|release`), and one-line summary.
- Require new BUG/fix tickets created for a shipped claim to include "Affects shipped claim:" with the ship-ledger claim id / landing SHA in the ticket body/Resolution.
- Add the rule to the review-round checklist (ticket 2) so review rounds consume it.

**Files likely touched:**

- `.plan/release/ship-ledger.md` (schema/rule note)
- `.plan/release/review-round-checklist.md` (cross-reference step)
- `.plan/tickets/README` or local template only if an existing ticket template is already used (avoid new template system)

**Acceptance Criteria:**

- [ ] A post-ship defect can be traced from defect ticket/commit -> shipped claim -> original implementation/landing refs using ledger + ticket/issue + git.
- [ ] Rule states required fields for a defect link (real refs, no prose-only).
- [ ] Review-round checklist includes "scan for post-ship defects and append linkage" before promotion/epic-close.
- [ ] At least one historical example is recorded using the rule.

**Verification:**

- Manual trace of the recorded historical example: defect fix commit -> ledger claim -> original landing commit.
- `git log -- <files>` for the example confirms temporal order.

**Risks / anti-goals:**

- Risk: over-linking unrelated fixes. Mitigation: require same claim/files/symbols and a one-line rationale.
- Anti-goal: no automatic blame bot; no new platform.

**Dependencies:**

- Depends on `TASK-ship-ledger-jsonl-implemented-shipped-post-ship.md`.
- Best applied together with `TASK-manual-review-round-checklist-promotion-epic-close.md`.

**Default-off / kill-switch / privacy:**

N/A. No raw content; refs only.

**Caveats:** TOCTOU: linkage is manual and may miss defects; review scan is required. Security: refs only. Authorization: maintainer/reviewer action. Parallelism: append-only ledger updates. Partial failure: missing link means unknown. Rollback: revert note/row. Stale state: rescan before promotion. Data races: none. Idempotency: one link per defect/claim pair. Observability: ledger and ticket refs.

**Do not build:**

No automatic blame bot, no new platform.

**Source / Related:**

- `.tmp/research/ticket-drafts-model-grading-gap2-and-fixups-2026-12-05.md` (3)
- `.tmp/research/model-grading-autorouting-gaps-2026-12-05.md` §4.1/§4.3
