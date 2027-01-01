<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: harness owner scoped events

**Type:** TASK
**Status:** Not Started
**Priority:** P1
**Effort:** Medium
**Tags:** harness, sse, notifications, permissions
**Caveats:** run records carry no owner, notification scope is an open operator decision

**Summary:** Deliver user-facing harness completion and permission notifications scoped to the owning owner/chat.

**Context:** No user-facing harness completion/permission notification exists; `run` SSE frames are admin-only because exec-log records carry no owner (`src/routes/harness/stream.ts:117-119`), and queue SSE only exists while the admin panel is mounted (`src/frontend/alpine/admin-harness-stream.ts:68-102`).

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] Add an owner/chat binding to the run record per the open scope decision.
- [ ] Owner-scoped completion and permission notifications fire without the admin panel mounted.
- [ ] Run/queue SSE authorization is owner-scoped; admin surface behavior unchanged.
- [ ] Targeted tests cover owner delivery and cross-owner denial.

## Evidence

- `src/routes/harness/stream.ts:117-119`

git issue: ca5c5f1

- `src/frontend/alpine/admin-harness-stream.ts:68-102`

## Caveats

Needs an owner/chat binding on the run record — open operator decision on notification scope.