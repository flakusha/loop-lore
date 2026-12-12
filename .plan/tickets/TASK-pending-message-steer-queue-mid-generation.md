<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Pending message steer queue mid generation

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-generation-flow-control

**Summary:** chatId-keyed pending-message map + SSE control event, reusing shipped cancellation/outbox.
**Context:** XG-04 (2026-12-13 duplicate check); epic-generation-flow-control.
**Acceptance Criteria:** Pending-message map, SSE event, composer controls; "pending message" not "steer".

## Summary

Add a `chatId`-keyed pending-message map, an SSE control event, and composer controls. Reuse the shipped cancellation/outbox path. Name the feature "pending message" throughout, not "steer". This is XG-04 from the 2026-12-13 duplicate check.

## Context

Under epic-generation-flow-control. Reuses the shipped abort acceptance criteria rather than defining a new cancellation path.

## Acceptance Criteria

- [ ] `chatId`-keyed pending-message map added for messages queued while generation is in flight.
- [ ] SSE control event published for pending-message state changes.
- [ ] Shipped cancellation/outbox path reused; no second cancellation mechanism.
- [ ] Composer controls for editing/removing a pending message.
- [ ] Terminology is "pending message" everywhere, not "steer".

## Open Questions

**Caveats:** none (reuse shipped abort AC). Hazards: concurrency on the pending map requires a shared gate; no authorization-boundary change; idempotent outbox replay; observable via SSE state events.

