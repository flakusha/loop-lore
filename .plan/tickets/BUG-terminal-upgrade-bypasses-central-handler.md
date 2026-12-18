<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: terminal upgrade bypasses central handler (headers/log missed on reject)

**Status:** Not Started
**Priority:** high
**Effort:** Small
**Caveats:** security, authorization, logging

**Summary:**

The terminal WebSocket upgrade bypasses the central handler, so rejected upgrades miss the standard response headers, request logging, and X-Request-Id that every other route gets. Route the upgrade through the central handler so accept and reject paths are observed identically. Scope is the bypass leg only: the terminal Origin allowRemote policy leg stays OPERATOR per .tmp/intercom/FOLLOWUPS-hier-1216.md S7 and is not part of this ticket.

**Context:**

Evidence (.tmp/intercom/FOLLOWUPS-research-1216.md S3, RF-B.10): terminal upgrade bypasses central handler (headers/log/X-Request-Id missed on reject). Sources: .tmp/research/remaining-followups-2026-12-13.md S4#10, .tmp/intercom/FOLLOWUPS-research-1216.md S3, .tmp/intercom/FOLLOWUPS-hier-1216.md S1 (bypass leg) and S7 (Origin allowRemote policy leg stays OPERATOR).

**Acceptance Criteria:**

- [ ] Terminal upgrade goes through the central handler; rejected upgrades carry the standard headers including X-Request-Id and are logged like other rejects
- [ ] Accepted upgrades behave as before (no regression to the terminal session path)
- [ ] Regression tests cover the rejected-upgrade path (headers/log present)
- [ ] Origin allowRemote policy leg is untouched and remains OPERATOR-owned (hier S7)
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: 63b02f6
