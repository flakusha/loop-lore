<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Table cards chat preference

**Status:** Done (landed d031dad57)
**Priority:** Medium
**Effort:** Small
**Epic:** epic-chat-product-features
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

File-as-Done record for the tables-as-cards chat preference, landed on dev as `d031dad57`.

**Context:**

Filed by the 2026-12-24 plan reconciliation (W1-4/A10). Verified dev ancestor 2026-12-24; no pre-existing ticket found by filename/content grep at filing. Git issue `812a245`.

**Acceptance Criteria:**

- [x] Tables-as-cards preference available in chat (landed `d031dad57`)
- [x] Epic-bound to an existing chat epic (`epic-chat-product-features`)
