<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Honkbox capability golden fixture and feature key reconciliation

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-platform-integrations
**Tags:** honkbox
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Promoted from REVIEW-ticket-gaps-1216.md (proposed filing 2, P2).

Evidence / scope note: the golden real `/v1/capabilities` document parse test already landed (honkbox-fixture-tests, dev 5824f3e3 / c34e0585), so this ticket is scoped to the remaining gaps only: phantom-key reconciliation and the 403/scope admin-UI verification. Do not re-file the landed fixture test.

Problem/Evidence:

- Phantom keys `imageOps` / `tools` / `recognition` in `src/integrations/honkbox/capabilities.ts` need removal or mapping.
- Honkbox-only keys (`realtime`, `moe_cache`, `kv_quant`, `spec_decoding`, `vae_clip`, `rag`) need an explicit decide/keep decision.
- The 403/scope admin-UI distinction needs verification in the same pass; split a BUG only if verification fails.

**Acceptance Criteria:**

- [ ] Landed golden-fixture parse test acknowledged (dev 5824f3e3 / c34e0585); no duplicate fixture filed.
- [ ] Phantom keys (`imageOps`/`tools`/`recognition`) removed or mapped, with fixture coverage.
- [ ] Honkbox-only keys (`realtime`, `moe_cache`, `kv_quant`, `spec_decoding`, `vae_clip`, `rag`) explicitly decided (keep/map/drop) and pinned by fixtures.
- [ ] 403/scope admin-UI distinction verified; BUG split only if verification fails.

git issue: eb70751
