<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Spoiler free branch reads

**Status:** Done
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

- [x] Read semantics over branches hide future/unseen content.
- [x] Memory and game-state reads apply the same spoiler rule.
- [x] Explicit spoiler flag, default off.
- [x] Branching already covered; no refile.

## Resolution

Implemented the shared pure spoiler scope (`src/chat/spoiler-free.ts`) keyed on `chats.active_branch_id` + root-to-fork chain, wired as explicit `spoilerFree=true` through messages list/detail/variants routes, game-state latest/history routes, and the generation/prompt path (`GenerateRequest.spoilerFree` -> `PromptAssembler` prompt chat-history/memories/game-state sections), plus memory provisioning. Flag off preserves legacy bytes; filters are pure/idempotent and branch rows are never written. Branching was not refiled. **Status note (2026-12-31 reconcile):** landed on dev as `a363f1932` (`feat(chat): add spoiler-free branch-scoped reads`); force-finalize skipped Step 2/3 gates, so full `bun run check` was not re-run on dev (targeted suites green per `FIXED-next-1231i.md`).

## Cross-links

- do not refile branching

## Open Questions

**Caveats:** none — no decision gate recorded (XG-36 gate = none). Hazards: spoiler filter is a read-path boundary (default off preserves behaviour); no writes to branch data; pure filtering is idempotent; observable via spoiler-flag tests.

