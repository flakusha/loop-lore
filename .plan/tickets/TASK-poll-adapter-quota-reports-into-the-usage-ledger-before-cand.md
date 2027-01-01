<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Poll adapter quota reports into the usage ledger before candidate admission

**Status:** Not Started
**Priority:** high
**Effort:** Medium
**Epic:** epic-harness-integration

**Summary:** Poll harness adapter quota reports into the usage ledger before candidate admission, so a reported-exhausted account is not dispatched until rpm/token caps bite.

**Context:** `applyUsageReports` (`src/integrations/harness/usage-ledger.ts:90`) and `fetchUsageReports` (`src/integrations/harness/generic-acp.ts:534`) had no production caller, so the director-verified `"quota"` verdict (`usage-ledger.ts:113-118`) never fired and `quotaResetAt` (`src/routes/harness/usage.ts:34`) stayed null. Implementation landed in the `promotion-1204` worktree (`profile-selector.ts` `pollQuota()`; injected clock, 60 s TTL, breaker-trip repoll) and is pending landing on dev.

**Acceptance Criteria:**

- [ ] Reports are polled on candidate admission with the approved TTL (on breaker-open plus a 60 s TTL) and fail-closed block semantics; degrade only by explicit per-profile opt-in.
- [ ] Exhaustion yields the ledger quota verdict and a non-null reset time in admin usage.
- [ ] Absence of a report preserves today's admission behavior.

**Caveats:** TOCTOU (a report can expire between poll and admission — the verdict uses the snapshot applied at admission); stale state (absent/unsupported report leaves the ledger as sole authority); partial failure (a failed poll logs and preserves prior behavior); observability (record poll result and denial reason). No new config surface.
