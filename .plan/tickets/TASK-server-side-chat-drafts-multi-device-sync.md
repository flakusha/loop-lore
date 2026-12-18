<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: server-side chat drafts (multi-device sync, last-write-wins)

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Caveats:** security, authorization, stale state, idempotency

**Summary:**

Persist per-user chat drafts server-side with last-write-wins per chat draft by server timestamp; localStorage remains the offline cache. Privacy leg to confirm at start: server-synced drafts reverse the stated plaintext-on-device posture (REVIEW-fe-plan W12) so plaintext vs client-encrypted blob must be settled with the operator before the storage shape is fixed; the sync semantics themselves are decided (PLAN-index-1214g S6 E2).

**Context:**

Evidence: src/frontend/alpine/chat-drafts.ts is local-only (localStorage snapshot). Related Done ticket TASK-composer-draft-persistence covers local scope only; the server leg is this ticket. Sources: .tmp/intercom/PLAN-index-1214g.md S6 E2, .tmp/intercom/FOLLOWUPS-intercom-1216.md W12, .tmp/intercom/FOLLOWUPS-research-1216.md S6.

**Acceptance Criteria:**

- [ ] Draft storage shape settled (plaintext vs client-encrypted) and recorded in ticket
- [ ] Server draft rows per user/chat with LWW by server timestamp; localStorage offline cache intact
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: be91308
