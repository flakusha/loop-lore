<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: GM story-notes role access matrix

**Status:** Not Started
**Priority:** Medium
**Effort:** Medium
**Epic:** epic-gm-shadow-notes

**Summary:**

Define and enforce the role-access matrix for the GM assistant story-notes panel (gap-audit E8): the tab strip ships in src/components/chat/gm-panel.html but no role gating is visible in gm-panel.html or src/frontend/alpine/gm-panel.ts.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated

## Verification

Verified 2027-01-01 against current source:

- Frontend gap confirmed: `src/components/chat/gm-panel.html` renders the tab strip purely from `$store.ui.gmAssistantTab` with no role condition, and `src/frontend/alpine/gm-panel.ts` loads `/api/v1/chats/:id/shadow-notes` and `/whitenotes` without role checks. `src/views/chat.html:268` mounts the panel unconditionally.
- Server side is already gated: all GM-notes CRUD/reveal routes call `checkChatSettingsAccess` (`src/chat/service/access.ts:201` — `admin.chat`, chat creator, `role_in_chat = owner`, `role_in_chat = gm`), via `src/routes/gm-notes/shared.ts`, `whitenotes.ts`, and `shadow.ts` reveal (`shadow.ts:108`).
- Remaining scope is therefore the frontend panel/tab role-access matrix plus documenting it; status left Not Started.
