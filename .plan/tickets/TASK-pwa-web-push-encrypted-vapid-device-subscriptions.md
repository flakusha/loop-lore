<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: PWA Web Push (DB-encrypted server VAPID, per-device subs, 30-day purge)

**Status:** Not Started
**Priority:** medium
**Effort:** Large
**Caveats:** security, authorization, stale state

**Summary:**

Implement PWA Web Push notifications per the settled S4.8 design: the server generates its VAPID keypair and stores the private key DB-encrypted, push subscriptions are per-user/per-device, and stale subscriptions are purged after 30 days. The session-decision leg is settled; this ticket is the build.

**Context:**

Evidence (.tmp/intercom/FOLLOWUPS-intercom-1216.md and .tmp/intercom/FOLLOWUPS-research-1216.md S6, E10): PWA Web Push with server-generated DB-encrypted VAPID, per-device subs, 30-day purge (PLAN S4.8/E10); scout grep found no PushManager/VAPID code in src at filing time. Sources: .tmp/intercom/PLAN-index-1214g.md S4.8 and S5/E10, .tmp/intercom/FOLLOWUPS-hier-1216.md S3.

**Acceptance Criteria:**

- [ ] Server generates the VAPID keypair; the private key is stored DB-encrypted (never plaintext config or repo-tracked files)
- [ ] Per-user/per-device push subscriptions are stored, listed, and revocable by their owner
- [ ] Subscriptions unused for 30 days are purged; expired/410 endpoints are removed on send failure
- [ ] A push can be sent end-to-end to a subscribed device in tests (mocked push service) without leaking other users subscriptions
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: a459c99
