<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Spoiler free branch reads

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-conversation-branching

**Summary:** Read semantics over branches + memory + game-state hiding future/unseen content, spoiler flag default off.
**Context:** XG-36 (2026-12-13 duplicate check); do not refile branching.
**Acceptance Criteria:** Branch/memory/game-state hiding, default-off spoiler flag, no branching refile.

## Summary

Add read semantics over branches, memory and game-state that hide future/unseen content, with an explicit spoiler flag defaulting off. Do not refile branching. This is XG-36 from the 2026-12-13 duplicate check.

## Context

Under epic-conversation-branching. No decision gate recorded.

## Acceptance Criteria

- [ ] Read semantics over branches hide future/unseen content.
- [ ] Memory and game-state reads apply the same spoiler rule.
- [ ] Explicit spoiler flag, default off.
- [ ] Branching already covered; no refile.

## Cross-links

- do not refile branching

## Open Questions

**Caveats:** none — no decision gate recorded (XG-36 gate = none). Hazards: spoiler filter is a read-path boundary (default off preserves behaviour); no writes to branch data; pure filtering is idempotent; observable via spoiler-flag tests.

