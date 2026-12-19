<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Battle end representation in chat/VN: summary message vs panel state

// hint: Structural and logic conflict. Both design and behavior differ.
**Status:** in_progress
**Status Note:** [2026-12-19] D4-A deterministic end card and D4-B bounded LLM prose shipped; D4-C expandable/VN overlay/egui remains deferred (see Decision below). Stays In Progress while D4-C is open; targeted battle tests 44 pass / 0 fail across 6 files, browser/visual verification not run.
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
- **D4-B (shipped):** optional LLM prose over `battle.log` via `generateBattleProse` (`src/rpg/service/battles/summary.ts`) through the shared AUX pipeline task `battle-summary`; hard 1500 ms timeout, 200 output-token cap, 600-char accepted-prose cap, log capped at 60 entries x 240 chars. The persisted deterministic summary stays authoritative and prose is dropped on timeout/error/empty/malformed output; GET reads never spend a model call.
- **D4-C (deferred):** expandable/collapsible summary card with full-log reveal, VN result overlay animation, and egui parity.

**Evidence (2026-12-19):** `src/rpg/service/battles/summary.ts` (`buildBattleSummary`), terminal summary payloads in `src/assistant/commands/battle.ts` / `attack.ts` / `battle-utils.ts`, `GET /api/battle/:id` with chat-access isolation in `src/routes/battle/read.ts`, and the deterministic end card in `src/frontend/battle/end-card.ts` rendered by `src/frontend/battle/panel.ts`. Targeted battle tests: 94 pass / 0 fail across 10 files (lane F evidence).

**D4-B evidence (2026-12-19):** `BATTLE_PROSE_BUDGET`, `buildBattleProsePrompt`, `generateBattleProse` in `src/rpg/service/battles/summary.ts`; wired through `loadBattlePanelPayload` (`src/assistant/commands/battle-utils.ts`) from `/battle end` and `/attack`; AUX task `battle-summary` registered in `src/aux-pipeline/types.ts` + `template-registry.ts`. Tests cover accepted prose, caller failure, timeout, empty/non-string output, prompt bounding, non-terminal skip, and payload attachment/fallback determinism.

**Acceptance Criteria:**

- [x] Deterministic battle-end card backed by persisted payload/read route in chat/VN
- [x] Terminal `/battle end` and `/attack` return deterministic summary payload
- [x] D4-B LLM prose summary with bounded cost/latency budget and deterministic fallback
- [ ] D4-C expandable card, VN result overlay, egui parity (deferred)
- [x] Tests passing
- [x] Documentation updated (ticket decision/deferrals)

Imported from git issue aeb002e.

git issue: aeb002e

## Merge (2026-12-19, operator)

Merged into `TASK-BATTLE-SUMMARY-LLM-PROSE-EXPANDABLE-CARD-VN-OVERLAY` (b8528e7). Ruling: summary message in chat + expandable VN card. This ticket is retired as superseded.
