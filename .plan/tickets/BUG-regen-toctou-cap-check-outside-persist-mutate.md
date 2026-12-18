<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: regen cap check races persist mutate (TOCTOU)

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Caveats:** TOCTOU, data races, parallelism, idempotency

**Summary:**

The regeneration cap is read before persist and enforced outside the persist mutate, so two concurrent regens both observe headroom and both proceed past the cap.

**Context:**

Evidence: CONFIRMED-LIVE in .tmp/research/gap-reconcile-r1-1210.md B3 (bughunt #1) and .tmp/research/next-issues-harvest-2026-12-10.md #15: cap read pre-persist in the lifecycle path. Fix direction: move cap check and increment inside the persist mutate from fresh state with a per-retry closure flag; concurrent-pair test. Sources: .tmp/intercom/FOLLOWUPS-research-1216.md S4.

**Acceptance Criteria:**

- [ ] Cap check and increment happen atomically inside the persist mutate
- [ ] Concurrent regen pair test: cap never exceeded
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: cec2812
