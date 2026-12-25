<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Battle end representation in chat/VN: summary message vs panel state

**Status:** In Progress
**Status Note:** [2026-12-19] D4-A deterministic end card and D4-B bounded LLM prose shipped and persisted; D4-C shipped on both surfaces (web collapsible end card with full-log reveal + VN result overlay; egui collapsible transcript card from the message-row summary text). Stays In Progress pending landing and the full check (not finalized); combined targeted evidence: frontend 519 pass / 63 skip / 0 fail across 53 files, battle backend + aux 403 pass / 0 fail across 36 files, egui 81 passed / 0 failed across 2 suites; browser/visual verification not run.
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
- **D4-B (shipped):** optional LLM prose over `battle.log` via `generateBattleProse` (`src/rpg/service/battles/summary.ts`) through the shared AUX pipeline task `battle-summary`; hard 1500 ms timeout, 200 output-token cap, 600-char accepted-prose cap, log capped at 60 entries x 240 chars. The persisted deterministic summary stays authoritative and prose is dropped on timeout/error/empty/malformed output. Accepted prose is persisted on the battle row (migration 057) and later GET reads reuse it; reads never spend a model call.
- **D4-C (shipped):** expandable/collapsible summary card with full-log reveal, VN result overlay animation, and egui parity. Web: `src/frontend/battle/end-card.ts` + `src/frontend/battle/panel.ts` + `src/frontend/vn/battle-result-overlay.ts`. Egui: pure `native/loop-lore-egui/src/battle.rs` parser/model + collapsible transcript card in `app.rs`.

**Evidence (2026-12-19):** `src/rpg/service/battles/summary.ts` (`buildBattleSummary`), terminal summary payloads in `src/assistant/commands/battle.ts` / `attack.ts` / `battle-utils.ts`, `GET /api/battle/:id` with chat-access isolation in `src/routes/battle/read.ts`, and the deterministic end card in `src/frontend/battle/end-card.ts` rendered by `src/frontend/battle/panel.ts`. Targeted battle tests: 94 pass / 0 fail across 10 files (lane F evidence).

**D4-B evidence (2026-12-19):** `BATTLE_PROSE_BUDGET`, `buildBattleProsePrompt`, `generateBattleProse` in `src/rpg/service/battles/summary.ts`; wired through `loadBattlePanelPayload` (`src/assistant/commands/battle-utils.ts`) from `/battle end` and `/attack`; AUX task `battle-summary` registered in `src/aux-pipeline/types.ts` + `template-registry.ts`. Tests cover accepted prose, caller failure, timeout, empty/non-string output, prompt bounding, non-terminal skip, and payload attachment/fallback determinism. Persistence: migration 057 adds a nullable `battles.prose`; `persistBattleProse` trims/truncates to the prose budget and ignores empty output; `GET /api/battle/:id` serves persisted prose and never calls the model.

**D4-C web evidence (2026-12-19):** `renderBattleEndCard` (`src/frontend/battle/end-card.ts`) now folds the complete battle log into a native `<details>` disclosure that reuses `renderBattleLog` (safe `textContent`, damage chips, roll chips); `src/frontend/battle/panel.ts` keeps the always-visible log while a battle is active and only folds it for terminal payloads carrying a summary. The VN result overlay (`src/frontend/vn/battle-result-overlay.ts`, triggered from `src/frontend/alpine/chat-actions/battle.ts` on a terminal summary) is a non-modal dialog with a close control and Escape dismiss, focus move/restore, and a reduced-motion opt-out; `destroyVnRenderer` dismisses it.

**D4-C egui evidence (2026-12-19):** pure `native/loop-lore-egui/src/battle.rs` parses the terminal summary text appended to a message row (`BattleOutcome`, `BattleSummary`, `parse_message`, stable `card_id`, `BattleCardState`) with no egui dependency; `app.rs` renders a grouped, collapsible transcript card (headline always visible, detail lines + trailing prose when expanded) and clears per-chat state on chat switch. Parity boundary: egui receives message rows only, so the card shows the headline/outcome, rounds/combatants/survivor count and fallen names from that text - the structured battle log, survivor names and D4-B prose stay panel-only. Rust checks: `cargo test` 81 passed / 0 failed (2 suites), `cargo fmt --check` PASS, `cargo clippy --all-targets -- -D warnings` clean, wasm check OK.

**Acceptance Criteria:**

- [x] Deterministic battle-end card backed by persisted payload/read route in chat/VN
- [x] Terminal `/battle end` and `/attack` return deterministic summary payload
- [x] D4-B LLM prose summary with bounded cost/latency budget and deterministic fallback
- [x] D4-B prose persisted with the battle and served on read without an LLM call
- [x] D4-C expandable card, VN result overlay, egui parity
- [x] Tests passing
- [x] Documentation updated (ticket decision/evidence)

Imported from git issue aeb002e.

git issue: aeb002e

## Merge (2026-12-19, operator)

Merged into `TASK-BATTLE-SUMMARY-LLM-PROSE-EXPANDABLE-CARD-VN-OVERLAY` (b8528e7). Ruling: summary message in chat + expandable VN card. This ticket is retired as superseded.
