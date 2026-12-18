<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: trade route leaks raw error.message to clients (V7)

**Status:** Not Started
**Priority:** high
**Effort:** Small
**Caveats:** security, input validation

**Summary:**

The trade route returns the raw error.message to the client (V7), leaking internal error detail. Clients must receive a sanitized error while the detail stays in server logs. The V2-V8 bounds audit remainder rides along as an acceptance item so the rest of that audit is closed or explicitly ticketed, not silently dropped.

**Context:**

Evidence (.tmp/intercom/FOLLOWUPS-research-1216.md S7, B5/V7): trade route leaks raw error.message (+ V2-V8 bounds audit remainder); no ticket found at scout time. Sources: .tmp/research/gap-reconcile-1216.md B5/C20, .tmp/intercom/FOLLOWUPS-research-1216.md S7, .tmp/intercom/FOLLOWUPS-hier-1216.md S1.

**Acceptance Criteria:**

- [ ] Trade route client errors no longer include raw error.message; detail is logged server-side only
- [ ] V2-V8 bounds audit remainder completed: each remaining item fixed, or recorded in this ticket as a follow-up with a reason
- [ ] Regression tests assert the client-visible error body for the V7 path contains no raw internal message
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: d4ad57a
