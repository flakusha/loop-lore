<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: member harness permission ui

**Type:** TASK
**Status:** In Progress
**Priority:** P1
**Effort:** Medium
**Tags:** harness, permissions, frontend, member
**Caveats:** owner-scoped routes, no new route shapes, cross-owner denial must be tested

**Summary:** Add a member-facing pending permission-ask list with approve/deny in the Assistant tab.

**Context:** Permission ask routes are owner-scoped for non-admins (`src/routes/harness/permissions.ts:5-13,107-136`) but the only web UI is the admin panel (`src/components/harness/admin-harness-panel.html:40-134`); members see a count only (`src/components/chat/assistant-panel.html:55-64`, `src/frontend/alpine/chat-harness-status.ts:5-10`).

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] Assistant tab shows a member-facing pending-ask list using existing owner-scoped permission route shapes.
- [ ] Approve/deny controls send only `allow_once`/`reject_once`.
- [ ] Another principal's asks are not exposed through the member surface.
- [ ] Targeted tests cover owner-scoped list, `allow_once`, `reject_once`, and cross-owner denial.

## Evidence

- `src/routes/harness/permissions.ts:5-13,107-136`

git issue: dfafd8d

- `src/components/harness/admin-harness-panel.html:40-134`
- `src/components/chat/assistant-panel.html:55-64`
- `src/frontend/alpine/chat-harness-status.ts:5-10`