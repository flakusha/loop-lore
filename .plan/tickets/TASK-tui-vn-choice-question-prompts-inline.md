<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: TUI VN choice-question prompts inline

**Status:** In Progress
**Priority:** medium
**Effort:** Medium
**Epic:** epic-visual-novel-mode
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

HarnessReuse Group-2 TUI slice (T6): VN choice/question prompts inline in the transcript.

**Ground state:** Pending VN choices/questions come from `vnChoiceRoutes`/`vnQuestionRoutes` (wired `src/routes/chats/index.ts:62-63`); TUI renders nothing for pending prompts. Distinct from `BUG-chat-vn-choices-idor-*` (access-guard fixes on the same routes, not TUI surface).

**Adopt/adapt/defer:** No external URL for this slice; the numbered-option inline render follows the T5 branch-list numbered-row pattern.

**Acceptance criteria:**

- [ ] Pending VN choice/question renders as numbered options in the transcript.
- [ ] Replying with the option number POSTs the decision.
- [ ] Expired/decided prompts render as plain history (no dead input).
- [ ] A choice carrying `locationId` updates the chat location via `PUT /api/v1/chats/:id/location`; prompt rows reflect the new location (`src/tui/chat/vn-prompts.ts:187-226`, `src/chat/service/vn-choices.ts:184-186,294`).
- [ ] A `pending_choice`/`pending_question` 409 renders its typed reason and reloads prompts at the returned `sceneIndex`, mirroring `src/frontend/vn/scene-renderer/controller.ts:84-93`.

**Context:**

The TUI posts VN decisions but ignores `body.locationId`, so a choice that moves the scene leaves the chat on the previous location (`src/tui/chat/vn-prompts.ts:187-226`; server contract `src/chat/service/vn-choices.ts:184-186,294`). The web caller performs `PUT /api/v1/chats/:id/location` and recovers from `pending_choice` 409s by reopening the returned `sceneIndex` (`src/frontend/vn/choice-cards-select.ts:95-119`, `src/frontend/vn/scene-renderer/controller.ts:84-93`). Research: .tmp/research/inchat-canvas-extra-gaps-frontend-2026-12-05.md §8.

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated
