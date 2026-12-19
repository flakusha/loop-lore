<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Battle end representation in chat/VN: summary message vs panel state

**Status:** In Progress
**Status Note:** [2026-12-19] D4-A deterministic end card shipped; D4-B LLM prose and D4-C expandable/VN overlay/egui deferred (see Decision below). Stays In Progress while the deferred AC remain open; targeted battle tests 94 pass / 0 fail, browser/visual verification not run.
**Priority:** high
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Decides how an entire battle is represented in chat/VN once resolved. Today: each /attack and /battle start/end emits a systemMessage (start banner, Combat over line, Battle ended) inside the normal message stream, battle.log persists per-action entries, the panel renders the log scrollbox - there is NO generated summary message, NO expandable/collapsible summary card, NO post-battle VN beat. Decide: (a) end-of-battle summary message content (rounds, victor, XP granted via rewards leg, loot) + generator (deterministic template vs LLM summary of battle.log), (b) expand-in-place UX (collapsed summary with click-to-expand full log) vs current always-visible log panel, (c) VN overlay treatment (choice-card style result card vs chat-only line). Blocks implementation.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Decision (2026-12-19):**

Keep one canonical ticket (this one); `TASK-BATTLE-SUMMARY-LLM-PROSE-EXPANDABLE-CARD-VN-OVERLAY` is retired as a duplicate.

- **D4-A (shipped):** terminal `/battle end` and `/attack` action payloads carry the persisted `battle` view plus deterministic `buildBattleSummary` payload; `GET /api/battle/:id` returns the persisted battle view and summary for owned chats; the chat/VN battle panel renders a deterministic `battle-end-card` from the summary.
- **D4-B (deferred):** LLM prose summary of `battle.log` with generation cost/latency budget and fallback to the deterministic template.
- **D4-C (deferred):** expandable/collapsible summary card with full-log reveal, VN result overlay animation, and egui parity.

**Evidence (2026-12-19):** `src/rpg/service/battles/summary.ts` (`buildBattleSummary`), terminal summary payloads in `src/assistant/commands/battle.ts` / `attack.ts` / `battle-utils.ts`, `GET /api/battle/:id` with chat-access isolation in `src/routes/battle/read.ts`, and the deterministic end card in `src/frontend/battle/end-card.ts` rendered by `src/frontend/battle/panel.ts`. Targeted battle tests: 94 pass / 0 fail across 10 files (lane F evidence).

**Acceptance Criteria:**

- [x] Deterministic battle-end card backed by persisted payload/read route in chat/VN
- [x] Terminal `/battle end` and `/attack` return deterministic summary payload
- [ ] D4-B LLM prose summary (deferred)
- [ ] D4-C expandable card, VN result overlay, egui parity (deferred)
- [x] Tests passing
- [x] Documentation updated (ticket decision/deferrals)

Imported from git issue aeb002e.

git issue: aeb002e
