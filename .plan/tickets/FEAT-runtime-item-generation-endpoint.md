<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# FEAT: runtime item generation endpoint

**Status:** In Progress
**Priority:** medium
**Effort:** Medium

**Summary:** No runtime item generation endpoint.
**Context:** Filed by Lane A per research dossiers; Lane C implements. Links TASK-item-generation where present.
**Acceptance Criteria:** endpoint generates item at runtime with validation; tests by Lane C.
**Caveats:** TOCTOU none; security: auth+bounds against generation cost abuse; authorization: chat/world participants; parallelism: shared tree; partial failure: no partial item on failure; rollback: revert; stale state: none; data races: none; idempotency: create semantics; observability: task refs.
