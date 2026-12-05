<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Bound world_event_log growth with prune job

**Status:** Not Started
**Priority:** high
**Effort:** Medium

**Summary:**

`emitWorldEvent` (`src/rpg/world-discovery/events.ts:39-67`) and travel events (`src/locations/travel-engine.ts:220-231`) append to `world_event_log` with ON CONFLICT DO NOTHING, `listWorldEvents` runs a full-table `countAll` on every page (`:113-130`), DDL has no expiry column (`src/db/migrations/002_worlds.ts:234-240`), and no prune path exists in `src/`. Add `pruneWorldEvents(db, beforeTick)` beside `listWorldEvents` and call it once from the existing `autonomy.world-tick` job (`src/cron/jobs.ts:237-273`), reusing the `log_retention_days` config family if the window must be operator-tunable.

**Context:**

Existing retention tickets target chat archives, telemetry and spills, never this table. World tick (1 min) plus travel tick (2 min) make the growth continuous. Pagination order (`tick_index DESC, id ASC`) and dedupe uniqueness must not change.

**Acceptance Criteria:**

- [ ] Row count stays bounded under continuous ticking.
- [ ] Prune deletes only rows older than the configured tick/age window and never the current tick.
- [ ] Total-order pagination and dedupe uniqueness remain unchanged.
- [ ] One unit test asserts the cut boundary and the current-tick survivor.

**Epic:** .plan/epics/epic-exploration-discovery.md
**Related:** .plan/tickets/TASK-publish-travel-tick-arrival-events-to-world-stream.md, .plan/tickets/TASK-2d-world-review-world-scoped-snapshot-and-event-sse-feed.md, .plan/tickets/TASK-travel-scheduler-tick.md
**Caveats:** data loss, partial failure, concurrency with writers, pagination stability. Default window must be conservative; never prune by wall-clock alone given the dedupe-key defect.
**Evidence:** src/rpg/world-discovery/events.ts:39-67,113-130; src/locations/travel-engine.ts:220-231; src/db/migrations/002_worlds.ts:234-240; src/cron/jobs.ts:237-286; .tmp/research/inchat-canvas-extra-gaps-backend-2026-12-05.md §5.
