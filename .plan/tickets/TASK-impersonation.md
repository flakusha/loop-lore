<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: EPIC: Impersonation System

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


> **Superseded by:** `.plan/tickets/TASK-impersonation-system.md` — canonical ticket for `epic-impersonation` (reconciliation 2026-12-24, `TASK-personas-impersonation-plan-docs-bookkeeping-sweep`). Preserved for reference only; update the canonical ticket instead.

**Status:** Wontfix
**Status Note:** Superseded by `TASK-impersonation-system.md` (duplicate pair collapsed 2026-12-24)
**Priority:** Medium
**Effort:** Low (remaining)
**Epic:** epic-impersonation
**Caveats:** Docs-only superseded stub — none applicable (no runtime change; validated by scoped plan validate format/status-vocab/linkage).

## Summary

Character impersonation — 1 character can be impersonated once per world (except disconnected/private chats). Personas (user identities) per-chat. Both inject into LLM prompt via `<user_persona>`.

## Implementation Status

### Done

- [x] DB: `impersonate_actor_id` + `persona_id` on `chat_participants`
- [x] API: `PUT /api/chats/:id/impersonate` with 1-per-world constraint
- [x] API: `PUT /api/chats/:id/persona`
- [x] API: Persona CRUD (`/api/personas/*`)
- [x] Service: `updateImpersonation()` with world constraint check
- [x] Service: `updateUserPersona()` helper
- [x] Prompt: `<user_persona>` section (impersonation > persona > none)
- [x] Frontend: Chat actions impersonation toggle + command dispatch
- [x] Frontend: Chat settings persona selector + impersonation toggle
- [x] Frontend: Personas page CRUD
- [x] Commands: `/impersonate` + `/char` with name→actor resolution
- [x] Participants endpoint enriched with actor display_name

### Remaining

- [ ] E2E tests for impersonation flow
- [ ] Memory isolation for impersonated characters

## Linked Epics

- `.plan/epics/epic-impersonation.md`
- `.plan/tickets/TASK-impersonation-system.md` — canonical ticket (this file superseded)
- `docs/spec/impersonation.md`
