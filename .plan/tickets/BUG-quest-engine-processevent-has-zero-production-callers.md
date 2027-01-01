<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: quest engine processEvent has zero production callers

**Status:** Done
**Priority:** high
**Effort:** Medium

**Summary:** Quest engine processEvent has zero production callers; no offered/accept/giver flow.
**Context:** Filed by Lane A per .tmp/research/rpg-gap-*-2026-12-20.md; Lane B implements quest wiring in shared tree rpg-blocks-play-1220.
**Acceptance Criteria:** [x] processEvent called from production path (applyEvents dispatch in src/story/events/application/apply.ts, chatId-gated; GM accept passes turn chat); [x] offered/accept/giver transitions exist and tested by Lane B (migration 061 giver/assignee columns, POST /quests/:id/accept, offered-accept.test.ts). Item rewards grant world_items instances (Q3).
**Resolution (Lane B, 2026-12-20):** AC met. Evidence: .tmp/intercom/FIXED-blocksplay-B-2026-12-20.md.
**Re-verified (2027-01-01):** production caller present — `src/story/events/application/apply.ts:12` imports `processEvent as processQuestEvent` and `:58` awaits it in the apply-events dispatch. Status closed to Done.
**Caveats:** TOCTOU: state transitions atomic; security: actor-scoped; authorization: chat participants; parallelism: shared worktree; partial failure: idempotent per event id; rollback: revert Lane B commits; stale state: none; data races: concurrent turns; idempotency: dedupe by event id; observability: quest event log.

## Resolution (2027-01-01)

Re-verified against current source; all AC satisfied.

- Production caller: `src/story/events/application/apply.ts:12` imports `processEvent` as `processQuestEvent`; `apply.ts:53-66` invokes it with `(worldId, chatId, successfulEvents)` for chat-scoped turns, and the engine dispatch is `src/story/quest-engine/progress.ts:51` / `index.ts:120-121`.
- Offered/accept/giver flow: columns land in `060_quest_offered_giver_assignee.ts` (not 061 as the ticket text guessed), create-as-offered in `src/story/quest-engine/lifecycle.ts:60-99`, single-shot CAS accept `:124-175`; route `POST /quests/:id/accept` at `src/routes/quests/quest.ts:70-94`, handler `src/routes/quests/handlers.ts:230-246`.
- Tests: `src/story/quest-engine/offered-accept.test.ts:5-7,116-150` (offered quest does not advance on events, accept binds assignee and is idempotent, production `applyEvents` wiring), route tests `src/routes/quests/handlers.test.ts:350-417` and `src/routes/quests/routes.test.ts`.
