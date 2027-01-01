<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Impersonation System

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** In Progress
**Status Note:** Implemented; canonical ticket for `epic-impersonation` (supersedes duplicate `TASK-impersonation.md`, reconciled 2026-12-24). Remaining: E2E tests, memory shareability filter for impersonated characters.
**Priority:** Medium
**Effort:** Low (remaining)
**Epic:** epic-impersonation
**Caveats:** Remaining items are feature gaps, not caveats (E2E tests, memory isolation); docs-only edit, no runtime change — validated by scoped plan validate format/status-vocab/linkage.

## Summary

Impersonation system: `impersonate_actor_id` on `chat_participants`, 1-per-location/timeline constraint (refined from 1-per-world), name→actor resolution from `/impersonate` command.

## Done

- [x] `impersonate_actor_id` + `persona_id` columns on `chat_participants`
- [x] `PUT /api/chats/:id/impersonate` with world constraint
- [x] `updateImpersonation()` service function
- [x] `/impersonate` + `/char` commands wired to dispatch actions
- [x] `impersonate-select` action resolves character name from participants
- [x] `<user_persona>` prompt section reads impersonated actor
- [x] Frontend toggle + state loading

## Remaining

- [ ] E2E tests
- [ ] Memory shareability filter for impersonated characters

## Acceptance Criteria

- [x] API returns 400 on 1-per-world conflict
- [x] `/impersonate <name>` resolves to actor ID and sets impersonation
- [x] `/impersonate off` clears impersonation
- [ ] Tests passing (e2e)
- [x] Documentation updated

## Related

- `.plan/epics/epic-impersonation.md`
- `.plan/tickets/TASK-impersonation.md` — duplicate, superseded (Wontfix) by this ticket
- `.plan/tickets/TASK-refine-impersonation-constraint-to-location-timeline-scope.md` — location/timeline scope refinement (Done)
- `docs/spec/impersonation.md`
