<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Plan validate format debt 9 tickets

**Status:** In Progress
**Priority:** Medium
**Effort:** Small
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Tracker for `plan validate` format debt: 23 format errors across 9 tickets, plus 3 links errors, to repair in the Wave 4 lane (execution is Lane C, not this filing).

**Context:**

Filed by the 2026-12-24 plan reconciliation (A16, Cluster X, unbound tracker per plan). Defect class per plan D-g is missing Summary/Context/Acceptance Criteria sections (not only Caveats). Baseline at filing: format 23 pre-existing + links 3 pre-existing. Git issue `53c9fdc`.

**Acceptance Criteria:**

- [x] All 9 format-debt tickets carry Summary/Context/Acceptance Criteria (repaired from bodies/history, not invented)
- [x] Scoped `plan validate --gates format,links` clean on the repaired set

Wave 4 lane (2026-12-24): repaired TASK-autorouting-media-history-failover-and-selector-split, TASK-autorouting-per-chat-pin-and-picker, TASK-autorouting-shared-ledger-aux-urgency, TASK-autorouting-slices-1-11-landing-tracker, TASK-autorouting-tos-pool-and-nonprogramming-ack, TASK-byo-subscription-env-credentials, TASK-per-model-pricing-per-1m-tokens, TASK-provider-usage-quota-discovery, TASK-tokenizer-based-prognosis-estimate. Validate: format 23 errors -> 0, links 3 -> 0; scoped format,links,tickets vs dev passes; markdownlint clean on touched files. Orphan pricing/provider-usage refs repointed to real filenames; nostr duplicate stub e1457ca closed as duplicate of bf0e083 (kept). Status stays In Progress pending landing.
