<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Context budget lore prune order

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Done
**Priority:** high
**Effort:** Medium
**Epic:** epic-chat-context-optimization

## Summary

Wire lore/memory/history pruning priority (sticky lorebook > permanent-emotion memories > recent lore > history) plus rarity-weighted lore token budgets into evaluateContextUsage degradation tiers. Executes the orphaned rarity-weighted-budget AC in epic-lore-knowledge; binds epic-lore-knowledge x epic-memory-knowledge-systems x TASK-chat-context-preference-per-scope.

## Acceptance Criteria

- [x] Implementation complete — budget ordering in `src/assistant/prompt/sections/lore.ts` (priority desc, then matched-key relevance, then stable insertion order).
- [x] Tests passing — 4 new cases in `src/assistant/prompt/sections/lore.test.ts` (relevance tie-break, deterministic ties, budget respected, byte-identical when everything fits); whole file 27 pass / 0 fail, 3x consecutive green.
- [x] Documentation updated — Unreleased CHANGELOG bullet under Changed; ordering contract documented in the section comment.

## Status Notes

### Stale premise corrected (2026-11-29, dev 9570fff88)

| Ticket summary claim | Evidence at HEAD | Verdict |
| --- | --- | --- |
| "Wire lore ... pruning priority ... into evaluateContextUsage degradation tiers" — cap missing | The runtime cap already exists and is configurable: `prompt.loreTokenBudget` (clamped, default `MAX_LORE_TOKENS`, `src/assistant/prompt/sections/lore.ts:216,341-345`) applied via the shared `selectWithinBudget` (`src/memory/budget.ts`); the admin UI already edits `lore_token_budget` | drift — cap shipped |
| Priority ordering missing | Entries already sort by `priority` desc before the budget pass (`lore.ts:209-211`) | drift — shipped |
| Rarity-weighted lore token budgets (orphaned epic-lore-knowledge AC) | `passesRarityWeight` gates ADMISSION (`lore.ts:134-136`) but the budget itself is not rarity-weighted per entry | still open — not in this lane's scope |

### What this lane implemented

The remaining gap: the budget tie-break used insertion order only. `selectWithinBudget` ranks by importance/confidence; the section now feeds entries ordered by priority desc, then the matched-key count the selective activation already computed (`lore.ts` budget-ordering comment), making the prune order relevance-aware with no new scoring system.

### Residuals

- Per-entry rarity-weighted budget scaling remains open (epic-lore-knowledge orphan) — candidate for its own ticket.
- History/memory prune order lives in `src/memory/budget.ts` (emotion-weighted) and was not touched.
