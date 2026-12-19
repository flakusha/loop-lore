<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: admin analytics conversation scope

**Type:** TASK
**Status:** Not Started
**Priority:** P1
**Effort:** Small
**Tags:** admin, analytics, frontend
**Caveats:** caller-scoped handler, label/scope drift, no cross-instance data

**Summary:** Fix the admin Analytics "Conversation" block so its label and data scope agree.

**Context:** The admin Analytics "Conversation" block shows the admin's own chats because the handler is caller-scoped (`src/routes/analytics/overview.ts:18-26`, wired at `src/frontend/alpine/admin-analytics.ts:198-200`).

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] Either relabel the block as the admin's own chats or add a clearly labeled admin-wide aggregate.
- [ ] No cross-instance/federation data in the conversation block.
- [ ] Label and handler scope agree; targeted test pins the chosen behavior.

## Evidence

- `src/routes/analytics/overview.ts:18-26`
- `src/frontend/alpine/admin-analytics.ts:198-200`

git issue: 327c32b


## Caveats

Decision open: relabel as the admin's own chats or add an admin-wide aggregate.