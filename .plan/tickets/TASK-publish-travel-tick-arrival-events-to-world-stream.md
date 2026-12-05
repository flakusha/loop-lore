<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Publish travel-tick arrival events to world stream

**Status:** Not Started
**Priority:** high
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

2026-12-05 correction: the 2-min tick now persists `transport:arrived`/`transport:departed` to `world_event_log` with tick-keyed dedupe (`src/locations/travel-engine.ts:197-238`, cron `src/cron/jobs.ts:275-286`), and an admin-only read route exists (`src/routes/admin/world-events.ts:35-73`). Arrivals are **not** silent at DB level; they are silent to players. `world-stream.ts:128-167` carries conditions only, `story-states/stream.ts:4-48` carries count/watermark summaries, and game-canvas/travel-status never hear arrivals. Publish arrival deltas on an existing world/story SSE frame instead of adding a table or poll loop.

**Context:**

`src/rpg/world-discovery/events.ts:113` (`listWorldEvents`) already reads the event log; the cheapest leg is a delta publisher on the existing beat. Keep the conditions and story-state frame shapes unchanged for existing consumers.

**Acceptance Criteria:**

- [ ] A world-page SSE client receives `transport:arrived` within one beat without adding a per-client polling loop.
- [ ] Replayed ticks do not duplicate events; tick-keyed dedupe from `travel-engine.ts` remains authoritative.
- [ ] Conditions/story-state frames keep their current shape; targeted stream and travel tests pass.
