<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Add ship-ledger JSONL for implemented-vs-shipped-vs-post-ship cross-reference

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-release-010.md

**Summary:**

Add an append-only `.plan/release/ship-ledger.jsonl` plus a tiny schema note so claims can be traced across implemented (worktree/commit) -> shipped (dev/finalize/push/tag) -> post-ship defects/review.

**Context:**

Post-finalization planning ticket filed from 2026-12-05 research drafts. No implementation landed in this ticket. Worktree/branch evidence is cited from local 1205 research/finalization notes; dev containment is unproven until finalized.

**Problem / why now:**

Promotions/gap reviews can prove "implemented in worktree" but there is no durable, append-only artifact that records claim -> implementation ref -> ship ref -> post-ship defect refs. This caused repeated manual reconciliation (`implemented-not-landed` vs finalized/pushed/tagged) and makes Gap 2 ("historical cross-reference...store this information and potentially include it into review rounds") unactionable. `.plan/release/` does not exist today.

**Evidence (file:line):**

- Gap definition and minimal schema proposal: `.tmp/research/model-grading-autorouting-gaps-2026-12-05.md` §4.1-4.2.
- Real drift: `model-grading-controls-1205` / `model-dispatch-overrides-1205` are implemented (FIXED notes) but not contained by dev (`git branch --contains 2872aa23e` / `893968f1a` => worktree branch only; dev `43ef3be5c`).
- Real landed/fix chain: `6b35b16d2` followed by `b02607377`, `bfba48bad`, `cf5f35abc`, `ada6e1b7c`, `267e08170` (`git log --oneline -30`).
- No existing release ledger: `.plan/` listing has no `release/`.

**Proposed change (minimal):**

git issue: c47b51f


- Add `.plan/release/ship-ledger.jsonl` (tracked, append-only, one JSON object per claim event/transition) with `ship-ledger/v1` schema from the gap doc: `v, ts, claim, claim_kind, tickets[], issues[], implemented{worktree,branch,commit,note,status}, shipped{dev_commit,finalize_run,pushed,tag,status}, post_ship_defects[], review{reviewed_at,reviewer,outcome,evidence[]}`.
- Add a short schema/readme note (same dir, markdown or JSON schema comment file) defining allowed status values and "latest line per claim wins / append superseding line" rule. No DB, no service, no UI.
- Update the first two real rows as examples: the two 1205 worktrees as `implemented-not-landed` (real SHAs/FIXED paths), and one landed historical example (promotion-1204 bundle + follow-up fixes) to prove the format.

**Files likely touched:**

- `.plan/release/ship-ledger.jsonl` (new)
- `.plan/release/ship-ledger.md` (new, tiny schema/usage note)
- optionally `.plan/README.md` index line (only if existing index conventions require it)

**Acceptance Criteria:**

- [ ] `.plan/release/ship-ledger.jsonl` exists with documented `ship-ledger/v1` fields and append-only rule.
- [ ] Every line is valid JSON and carries real refs only (commit SHA/branch/ticket/issue/FIXED/finalize-run where known); unknowns are `null`, never guessed.
- [ ] Ledger includes rows for `model-grading-controls-1205` and `model-dispatch-overrides-1205` marked not-shipped (current reality) and one historical landed+post-fix example.
- [ ] Status vocabulary distinguishes implemented-not-landed / landed-dev / finalized / pushed / tagged / abandoned.
- [ ] No runtime code, no daemon, no CI requirement added.

**Verification:**

- `jq -c . .plan/release/ship-ledger.jsonl >/dev/null` (or equivalent JSONL parse).
- `git branch --contains <recorded commit>` confirms recorded containment claims for sampled rows.
- `bun run plan:validate` if `.plan/` schema/index rules require it (confirm scope first).

**Risks / anti-goals:**

- Risk: stale manual entries. Mitigation: append-only + real-ref-only + review checklist (ticket 2).
- Risk: becoming a second ticket system. Anti-goal: no status workflow engine, no duplicate of ticket index; ledger references tickets/issues, does not replace them.
- Anti-goal: no auto-scraper required in v1; manual/agent-updated is fine.

**Dependencies:**

- None.
- Unblocks `TASK-manual-review-round-checklist-promotion-epic-close.md` and `TASK-post-ship-defect-cross-reference-review-rounds.md`.

**Default-off / kill-switch / privacy:**

N/A (docs/artifact only). Ledger must not contain prompts/content/secrets/raw error text; only refs/ids/SHAs/paths.

**Caveats:** TOCTOU: ledger is manual and can drift; containment checks are the proof. Security: refs/ids only, no secrets/prompts/content. Authorization: maintainer-updated artifact. Parallelism: append-only lines reduce merge pain. Partial failure: missing row means unknown, not shipped. Rollback: revert file. Stale state: superseded by later appended line. Data races: append-only convention. Idempotency: same claim transition may be appended once; readers use latest line per claim. Observability: the file is the audit trail.

**Do not build:**

No auto-scraper required in v1, no workflow engine, no dashboard, no bot.

**Source / Related:**

- `.tmp/research/ticket-drafts-model-grading-gap2-and-fixups-2026-12-05.md` (1)
- `.tmp/research/model-grading-autorouting-gaps-2026-12-05.md` §4.1-4.2
