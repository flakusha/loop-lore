<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# BUG: Achievement claimRewards double-credit race and lost reward on crash

**Status:** Done
**Status Note:** 2026-12-26 re-verified (dev @af2cc666a): `claimRewards` transaction + `claimed_at IS NULL` conditional + affected-rows gate at `src/rpg/achievements/service/progress.ts:175-210`; nw1226a achievements landing `d6c0b22f0` (via `44c5e533d`). Documentation AC left unchecked (no docs change).
**Priority:** high
**Effort:** Medium

**Summary:** achievement claimrewards double credit race and lost reward
**Context:** Context: src/rpg/achievements/service/progress.ts:144-182.
**Acceptance Criteria:** wrap claim+payout in db.transaction; gate UPDATE on claimed_at IS NULL and require numAffectedRows===1 before earning; mirror spendStoryPoints conditional-UPDATE pattern.

## Summary

Context: src/rpg/achievements/service/progress.ts:144-182. Severity: blocking. Check-then-act: claimedAt read at L152, unconditional UPDATE at L159-168, earnStoryPoints payout at L171-173 — no transaction, no conditional-UPDATE guard. Two concurrent POST /claim both pass the check → double currency credit; crash between UPDATE and payout permanently loses the reward. Repro: two parallel claimRewards calls on a fresh unlocked achievement. Fix: wrap claim+payout in db.transaction; gate UPDATE on claimed_at IS NULL and require numAffectedRows===1 before earning; mirror spendStoryPoints conditional-UPDATE pattern.

## Acceptance Criteria

- [x] Implementation complete
- [x] Tests passing
- [ ] Documentation updated
