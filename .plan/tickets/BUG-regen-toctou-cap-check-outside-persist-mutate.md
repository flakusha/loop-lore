<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: regen cap check races persist mutate (TOCTOU)

**Status:** Done
**Priority:** medium
**Effort:** Small
**Caveats:** TOCTOU, data races, parallelism, idempotency

**Summary:**

The regeneration cap is read before persist and enforced outside the persist mutate, so two concurrent regens both observe headroom and both proceed past the cap.

**Context:**

Evidence: CONFIRMED-LIVE in .tmp/research/gap-reconcile-r1-1210.md B3 (bughunt #1) and .tmp/research/next-issues-harvest-2026-12-10.md #15: cap read pre-persist in the lifecycle path. Fix direction: move cap check and increment inside the persist mutate from fresh state with a per-retry closure flag; concurrent-pair test. Sources: .tmp/intercom/FOLLOWUPS-research-1216.md S4.

**Acceptance Criteria:**

- [x] Cap check and increment happen atomically inside the persist mutate
- [x] Concurrent regen pair test: cap never exceeded
- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated


git issue: cec2812

## Resolution

Already fixed on dev.

- `src/turning/turn-manager/lifecycle.ts:33-45` — cap check (`currentAttempt >= host.maxRegenerations`) and increment run inside the `persistState` mutation; `granted` is rewritten on every retry to reflect the run whose write landed.
- `src/turning/turn-manager/state.ts:69-142` — `persistState` re-reads committed `story_state` and CAS-writes `WHERE story_state = <read>` on each retry (`PERSIST_RETRIES = 3`), re-applying the mutation to fresh state.
- Tests: `src/turning/turn-manager.test.ts:352-370` (concurrent pair at max-1 grants exactly one; final attempt = max); 83 pass / 0 fail combined targeted run recorded in `.tmp/intercom/FIXED-1230-A-security.md`.
