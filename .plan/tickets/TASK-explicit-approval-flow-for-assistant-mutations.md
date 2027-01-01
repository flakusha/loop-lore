<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Explicit approval flow for assistant mutations

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Done
**Priority:** high
**Effort:** Medium
**Epic:** epic-assistant-entity-access

## Summary

Require user confirmation for all mutation commands in epic-assistant-entity-access (modify/apply/duplicate/adapt, world-update/delete, item-transfer/drop/pickup), modeled on OpenClaw permissions_list_open/respond plus Hermes command approval. Compose with requireWorldAccess/requireWorldOwner and reuse src/assistant/quality/entity-creation.ts gates. Acceptance: confirmation gate specified per command.

## Acceptance Criteria

- [x] Implementation complete — every listed command already implements preview→confirm→apply on dev: `/create` (`src/assistant/commands/create.ts:189-190` + `src/routes/messages/create-entity-confirm.ts`), modify/apply/adapt/clone/duplicate/import/link (`apply.ts:10`, `adapt.ts:13-14`, `duplicate.ts:10-13`, `import.ts:11-15`, `link.ts:10-18`), `/world-update` `/world-delete` (`src/assistant/commands/worlds-mutate.ts:151,205`), `/item-transfer` `/item-drop` `/item-pickup` (`src/assistant/commands/items-instance.ts:178`); composed with requireWorldAccess/requireWorldOwner at the routes and the `entity-creation.ts` quality gates before preview.
- [x] Tests passing — `src/assistant/commands/worlds-mutate.test.ts:76-205`, `items.test.ts:471-502`, `create-entity-confirm.test.ts`, `commands/capability-coverage.test.ts:190-192` (pins `world-delete` destructive/irreversible tags).
- [x] Documentation updated — contract documented in `docs/spec/assistant-commands.md` ("Mutation approval contract" section), including guard composition (`write-*` review tier, judge-exempt slash commands by design, audit) and the explicit not-covered note.

## Status Notes

- Verified 2026-11-29 at dev 9570fff88; the ticket's per-command acceptance ("confirmation gate specified per command") is met by the shipped preview-action pattern; the guard's review tier deliberately exempts slash commands (`src/assistant/guard/pipeline.ts:12-15`) because the user confirmation step IS the approval.
- The per-session budget layer lands separately on branch `nc-session-budget` (`src/assistant/session-budget.ts`) and composes after these gates.
- Related follow-up: TASK-consolidate-per-command-assistant-confirm-flows-into-a-share (issue be163fc, low) — shared approval store + respond endpoint consolidation, pure refactor, not scheduled.
