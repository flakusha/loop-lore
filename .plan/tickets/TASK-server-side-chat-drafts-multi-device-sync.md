<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: server-side chat drafts (multi-device sync, last-write-wins)

**Status:** Wontfix
// hint: Structural and logic conflict. Both design and behavior differ.
**Status Note:** [2026-12-19] local-only decision — no server draft storage/sync in this slice; see Decision below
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

Server-side AC above are declined by the 2026-12-19 Decision (local-only): no server draft rows, endpoint, or plaintext/encrypted blob were added; `src/frontend/alpine/chat-drafts.ts` remains the localStorage implementation.



## Decision (2026-12-19, operator)

Wontfix for now. Local-only drafts are deliberate: `src/frontend/alpine/chat-drafts.ts:10` ("Server never sees pre-send text") and `:15`. Reopen only with a client-encrypted design; server plaintext is never acceptable.
## Decision (2026-12-19)

Keep chat drafts local-only. `src/frontend/alpine/chat-drafts.ts` snapshots composer text to `localStorage` per chat, and no server-side plaintext or client-encrypted draft blob/endpoint will be added. This preserves the stated plaintext-on-device privacy posture (REVIEW-fe-plan W12); cross-device sync is deliberately dropped rather than building a second storage/sync path. Existing local draft persistence (TASK-composer-draft-persistence) remains the shipped behavior.

git issue: be91308
