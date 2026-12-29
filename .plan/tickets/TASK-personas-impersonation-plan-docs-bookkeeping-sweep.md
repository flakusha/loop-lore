<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Personas/impersonation plan + docs bookkeeping sweep

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Done
**Status Note:** Impersonation plan bookkeeping reconciled 2026-12-24 (duplicate collapsed, stale statuses closed, epic linkage updated)
**Priority:** low
**Effort:** Medium
**Epic:** epic-impersonation
**Caveats:** Docs/bookkeeping only; items 3–5 left to their file owners (personality tickets, `docs/spec/impersonation.md` held by another lane, `handlers.ts` docstring); validated by scoped plan validate format/status-vocab/linkage.

## Summary

Reconciliation sweep (docs vs .plan vs src) found stale artifacts, all bookkeeping:

1. `epic-impersonation.md:36-44,58-59` gap list still claims command dispatch unhandled and no name-to-actor resolver — both done (WIRE-impersonate-command-palette-no-actionpayload-dispatch.md resolved in 2ac5cf29; TASK-impersonation-system.md marks them [x]). Update epic gaps/task list.
2. Collapse triple tracking: TASK-impersonation.md duplicates TASK-impersonation-system.md duplicates the epic; mark one superseded.
3. Mark TASK-character-multi-personality-system.md superseded by TASK-character-personality-integrity.md (integrity ticket supersedes only the non-`-system` variant but bans personality switching, contradicting the `-system` design).
4. docs/spec/impersonation.md documents /api/* only; code dual-mounts /api + /api/v1 (register-plugins.ts:198,209; v1/chats-surface.ts:31; v1/content-surface.ts:41) — note the mirror.
5. handlers.ts:199 stale 200-vs-201 docstring (may be folded into BUG-persona-update-on-cross-user-id-returns-200-ok-instead-of-40.md).
6. Path drift inside plan: epic cites src/chat/service.ts vs src/chat/service/participants.ts, and src/frontend/alpine vs src/ — fix refs while touching.

## Acceptance Criteria

- [x] Implementation complete
- [x] Tests passing (docs/bookkeeping only — no runtime code touched)
- [x] Documentation updated

## Resolution (2026-12-24)

Impersonation plan bookkeeping reconciled (docs/plan only, no runtime code):

- Duplicate pair collapsed: `TASK-impersonation-system.md` kept as the canonical ticket (inbound refs: `TASK-chat-variant-rpg-group.md` and git issue `f0b63b7`); `TASK-impersonation.md` marked Wontfix — superseded, cross-linked from both.
- `TASK-exclude-impersonated-actors-from-ai-turn-generation.md` closed Done with code citations (`src/generation/auto-gen/group-cascade.ts:173-190`, `src/chat/service/turn-order.ts:70-91`).
- `WIRE-extras-impersonateactorid-schema-validation.md` closed Done with corrected schema citation (`src/validation/schemas/chat.ts:286-293`).
- `epic-impersonation.md` gaps/statuses and integration points updated; gap list already showed command dispatch and name→actor resolution done, stale timeline-deferred note fixed.
- Out of this lane's owned file set, left for their owners: item 3 (`TASK-character-multi-personality-system.md` / `TASK-character-personality-integrity.md`), item 4 (`docs/spec/impersonation.md`, currently held), item 5 (`handlers.ts` docstring / `BUG-persona-update-on-cross-user-id-returns-200-ok-instead-of-40.md`). Item 6 path refs in `epic-impersonation.md` verified accurate (no stale `src/frontend/alpine`-only refs).

**Resolved:** 2026-12-29 registry-driven close: git issue ddff4ab (registry tip: ad7570b52 Konstantin Fedotov Auto-closed: appended .md marker marks TASK-PERSONAS-IMPERSONATION-PLAN)
