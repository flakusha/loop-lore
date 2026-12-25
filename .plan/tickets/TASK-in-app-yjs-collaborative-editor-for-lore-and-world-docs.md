<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: In-app Yjs collaborative editor for lore and world docs

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Not Started
**Priority:** low
**Effort:** Medium
**Epic:** epic-remote-harness-federation

## Summary

Extension: build on FEAT-swarm-mode-reconciliation to offer real-time multiplayer authoring of lore or world documents in-app, beyond Radicle git-based definitions. Scoped as a future FEAT.

## Acceptance Criteria

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated
- [ ] `y-websocket` provider behind an opt-in flag (default off); no dependency beyond `yjs` for the editor core.
- [ ] Per-world document rooms: collaboration scoped to one world lore/world doc set, with authorization before room join.
- [ ] Persistence writes back into the existing world doc records; no parallel document store.
- [ ] Tests for room scoping, opt-in gating and persistence round-trip.

## Related

- `FEAT-swarm-mode-reconciliation.md` (foundation)
- `epic-remote-harness-federation` (open, `287aa65`) — owner epic

git issue: b172e12
