<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: 2D world review: proximity query for nearby actors into group chat

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-actors
**Summary:** Radius/zone proximity lookup for nearby actors + group chats.
**Context:** FEAT click-to-move; joinable filters exact location only.
**Acceptance Criteria:** Nearby actors listed with one-tap join.

## Summary

2026-12-05 path correction: the joinable route is `src/routes/chat-membership/joinable.ts:45-68`, not `src/routes/chat-search/joinable.ts`; it still filters exact `world` + `location` (`:62-68`). Coordinates live on `locations.coord_x/y/z`; actor placement is in `actor_locations` (`src/locations/positions.ts:31-82,130-180`). Add a radius/zone lookup next to the joinable route returning nearby actors + their chats for one-tap join, without changing the exact-location filter. `actor_snapshots` remains plan-only, so the first slice must work from live position rows. Evidence: `.tmp/research/inchat-canvas-worldgen-nav-2026-12-05.md` §1, §5.6.

## Acceptance Criteria

- [ ] Radius/zone query returns nearby actors with joinable chats from `actor_locations` + `locations.coord_x/y/z`.
- [ ] Existing exact `world`/`location` joinable behaviour is unchanged.
- [ ] Targeted route/positions tests pass; world-scoped access gate retained.
