<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: TUI chat-picker/user-keys overlays lack sequence guard

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Caveats:** stale state, idempotency

**Summary:**

The TUI chat-picker and user-keys overlays apply async responses without a sequence guard, so a slow earlier response can overwrite the results of a newer request and leave the overlay showing stale rows. Both overlays must drop responses that are no longer the latest issued request.

**Context:**

Evidence (.tmp/intercom/FOLLOWUPS-research-1216.md S1, G-04): TUI chat-picker/user-keys overlays lack sequence guard (stale response overwrites newer); no ticket found at scout time. Sources: .tmp/research/gap-review-1216.md G-04, .tmp/intercom/FOLLOWUPS-research-1216.md S1, .tmp/intercom/FOLLOWUPS-hier-1216.md S1.

**Acceptance Criteria:**

- [ ] Chat-picker overlay applies only the latest issued request; stale responses are dropped
- [ ] User-keys overlay applies only the latest issued request; stale responses are dropped
- [ ] Regression tests simulate out-of-order responses for both overlays and assert the newer result wins
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: cc3f8a6
