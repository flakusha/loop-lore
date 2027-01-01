<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: harness session resume

**Type:** TASK
**Status:** Not Started
**Priority:** P1
**Effort:** Medium
**Tags:** harness, session, resume, persistence
**Caveats:** product definition of session resume is an open operator decision

**Summary:** Define and implement harness session resume over existing persisted state.

**Context:** There is no harness session object or resume endpoint: `/harness` is a stateless one-shot (`src/assistant/commands/harness-turn.ts:53-155`), and run history is admin-only (`src/routes/harness/index.ts:111-140`); chat transcript rows and workflow-session rehydration do persist.

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] Record the product definition of "session resume" vs persisted chat history in this ticket before implementation.
- [ ] If resume is chosen, add a session identity and owner-scoped resume endpoint using persisted chat transcript/workflow-session state rather than duplicating persistence.
- [ ] Run history and resume reads are owner-scoped, not admin-only.
- [ ] Targeted tests cover resume and cross-owner denial.

## Evidence

- `src/assistant/commands/harness-turn.ts:53-155`

git issue: d7b9877

- `src/routes/harness/index.ts:111-140`

## Caveats

Product definition of "session resume" vs persisted chat history is an open operator decision.