<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: TUI chat-picker/user-keys overlays lack sequence guard

**Status:** Done
**Status Note:** 2026-12-26 reconcile (dev @af2cc666a): premise stale — `loadSeq` guards live at `src/tui/chat-picker.ts:845,862` and `src/tui/user-keys-overlay.ts:221-228`; out-of-order regression tests at `src/tui/chat-picker.test.ts:385` and `src/tui/user-keys-overlay.test.ts:253`. AC boxes ticked except Documentation.
**Priority:** medium
**Effort:** Small
**Caveats:** stale state, idempotency

**Summary:**

The TUI chat-picker and user-keys overlays apply async responses without a sequence guard, so a slow earlier response can overwrite the results of a newer request and leave the overlay showing stale rows. Both overlays must drop responses that are no longer the latest issued request.

**Context:**

Evidence (.tmp/intercom/FOLLOWUPS-research-1216.md S1, G-04): TUI chat-picker/user-keys overlays lack sequence guard (stale response overwrites newer); no ticket found at scout time. Sources: .tmp/research/gap-review-1216.md G-04, .tmp/intercom/FOLLOWUPS-research-1216.md S1, .tmp/intercom/FOLLOWUPS-hier-1216.md S1.

**Acceptance Criteria:**

- [x] Chat-picker overlay applies only the latest issued request; stale responses are dropped
- [x] User-keys overlay applies only the latest issued request; stale responses are dropped
- [x] Regression tests simulate out-of-order responses for both overlays and assert the newer result wins
- [x] Implementation complete
- [x] Tests passing
- [ ] Documentation updated


git issue: cc3f8a6
