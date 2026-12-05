<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: Travel dedupe key uses wall-clock ms

**Status:** Not Started
**Priority:** high
**Effort:** Medium

**Summary:**

`src/cron/jobs.ts:282` passes `tickIndex: Date.now()` into `emitTransportEvent`; `src/locations/travel-engine.ts:223-231` embeds that value in `dedupe_key` with ON CONFLICT DO NOTHING, so a replay of the same logical tick mints a different key and duplicates arrivals. The documented invariant at `src/rpg/world-discovery/events.ts:41-45` explicitly forbids a timestamp or random id. Use the persisted integer tick cursor already demonstrated at `src/autonomy/scheduler/tick.ts:110` (`state.tick_count`) as the single argument, with no engine or schema change.

**Context:**

`TASK-travel-scheduler-tick.md` documents the dedupe-key format but not the origin of `tickIndex`; the three 2026-12-05 canvas research docs only say "tick-keyed dedupe" / "transport:arrived persisted". This is a writer-side replay defect, distinct from the arrival SSE/snapshot tickets. Live replay behavior is [UNVERIFIED] (source-contract inference only; no runtime check in the scout).

**Acceptance Criteria:**

- [ ] Re-running `locations.tick` for the same logical tick inserts zero new `world_event_log` rows.
- [ ] `tick_index` for travel events is a stable integer cursor, never epoch milliseconds.
- [ ] Every writer of `dedupe_key` satisfies the invariant in `src/rpg/world-discovery/events.ts:41-45`.
- [ ] Existing fixed-integer-tick replay tests stay green.

**Epic:** .plan/epics/epic-fractal-locations.md
**Related:** .plan/tickets/TASK-travel-scheduler-tick.md, .plan/tickets/TASK-publish-travel-tick-arrival-events-to-world-stream.md, .plan/tickets/TASK-2d-world-review-world-scoped-snapshot-and-event-sse-feed.md
**Caveats:** stale state, idempotency, parallelism, partial failure, replay safety. Travel cadence may differ from autonomy cadence; if so, persist a dedicated integer cursor rather than reusing tick_count blindly.
**Evidence:** src/cron/jobs.ts:282; src/locations/travel-engine.ts:223-231; src/rpg/world-discovery/events.ts:41-45; src/autonomy/scheduler/tick.ts:110; src/locations/travel-engine.test.ts:383-385; .tmp/research/inchat-canvas-extra-gaps-backend-2026-12-05.md §1.
