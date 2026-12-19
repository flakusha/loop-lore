<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Battle summary: LLM prose + expandable card + VN overlay

// hint: Structural and logic conflict. Both design and behavior differ.
**Status:** Wontfix
**Status Note:** [2026-12-19] Superseded by TASK-BATTLE-END-REPRESENTATION-IN-CHAT-VN-SUMMARY-MESSAGE-VS-PANE (D4-A deterministic card shipped there; D4-B/D4-C deferred there). Wontfix, not Done: no implementation/test AC are completed on this ticket itself.
**Priority:** medium
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Follow-up to D4-B/D4-C. Deterministic template summary ships as the fast track (D4-A, buildBattleSummary). Full-featured solution: (B) LLM prose summary of battle.log with generation cost/latency budget, fallback to the deterministic template on failure; (C) expandable summary card with click-to-expand log and VN choice-card styling across web/TUI/egui frontends. Blocks on representation-decision ticket aeb002e.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated

Imported from git issue b8528e7.


## Decision (2026-12-19, operator)

Representation is settled: an end-of-battle **summary message in chat** plus an **expandable VN card** (collapsed summary, click to expand the full `battle.log`; choice-card styling in VN). The pane-vs-message question is closed in favour of the message. `TASK-BATTLE-END-REPRESENTATION-IN-CHAT-VN-SUMMARY-MESSAGE-VS-PANE` (aeb002e) is merged into this ticket and retired.

## Resolution (2026-12-19)

Duplicate of `TASK-BATTLE-END-REPRESENTATION-IN-CHAT-VN-SUMMARY-MESSAGE-VS-PANE`. The deterministic summary fast track (D4-A) is now shipped through the canonical ticket: terminal `/battle end` and `/attack` payloads include the persisted battle plus deterministic summary, `GET /api/battle/:id` serves the persisted payload/summary, and the chat/VN battle panel renders the deterministic end card. D4-B (LLM prose summary) and D4-C (expandable summary card, VN result overlay animation, egui parity) are recorded as deferred in the canonical ticket rather than tracked twice. Status is `Wontfix` (superseded), not `Done`: the acceptance criteria on this ticket were never completed here, and the canonical ticket owns both the shipped D4-A work and the deferred D4-B/D4-C scope.

git issue: b8528e7
