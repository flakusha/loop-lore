<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: quest engine processEvent has zero production callers

**Status:** In Progress
**Priority:** high
**Effort:** Medium

**Summary:** Quest engine processEvent has zero production callers; no offered/accept/giver flow.
**Context:** Filed by Lane A per .tmp/research/rpg-gap-*-2026-12-20.md; Lane B implements quest wiring in shared tree rpg-blocks-play-1220.
**Acceptance Criteria:** [x] processEvent called from production path (applyEvents dispatch in src/story/events/application/apply.ts, chatId-gated; GM accept passes turn chat); [x] offered/accept/giver transitions exist and tested by Lane B (migration 061 giver/assignee columns, POST /quests/:id/accept, offered-accept.test.ts). Item rewards grant world_items instances (Q3).
**Resolution (Lane B, 2026-12-20):** AC met. Evidence: .tmp/intercom/FIXED-blocksplay-B-2026-12-20.md.
**Caveats:** TOCTOU: state transitions atomic; security: actor-scoped; authorization: chat participants; parallelism: shared worktree; partial failure: idempotent per event id; rollback: revert Lane B commits; stale state: none; data races: concurrent turns; idempotency: dedupe by event id; observability: quest event log.
