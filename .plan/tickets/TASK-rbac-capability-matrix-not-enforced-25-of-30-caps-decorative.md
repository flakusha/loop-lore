<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: RBAC capability matrix not enforced (14 of 33 caps decorative)

**Summary:** Wired the 14 named decorative caps into real enforcement points; matrix is now source-of-truth for those caps. world.browse/moderate have no distinct live route (documented in matrix comment). admin.backup wired on DB backup routes.
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Done
**Priority:** critical
**Effort:** Medium
**Epic:** epic-auth-access

## Summary

`src/users/permissions.ts` defined caps that were not checked by routes/services. This lane wired the named caps to matrix+ownership enforcement (no behavior widening). The matrix was also corrected so own-scope roles keep own caps (`chat.delete`, `character.delete_own`, `world.delete_own` for user/player; same for bot chat.delete) and `creator` no longer holds cross-user `*_any` content caps.

Corrected premise (2026-12-05 per NEXT-WAVE-PLAN-1205.md W3.3): of 33 capability strings, 14 never appear in `can()`/`requirePermission` calls; chat.create, character.create, world.create, world.view, export.*, import.own, moderation.*, chat.join ARE enforced and were wrongly listed as decorative.

## Acceptance Criteria

- [x] Named decorative caps wired to matrix checks (see mapping below)
- [x] Tests passing (targeted)
- [x] Documentation updated (matrix comment + ticket)

## Mapping (2026-12-05, rbac-matrix-sot-1205)

| Cap | Enforcement point | How |
|---|---|---|
| `chat.delete` | `src/chat/service/visibility.ts` `hardDeleteChat` | requires `can(role, "chat.delete")` OR `admin.chat` bypass AND existing settings-access/ownership fact (`checkChatSettingsAccess`: admin.chat / creator / owner participant / GM). Matrix grants chat.delete to user/player/bot (own delete preserved) + chat.*/* roles. |
| `character.edit_own` | `src/routes/characters/update.ts` | owner + `can(role, character.edit_own)` OR `can(role, character.edit_any)`. |
| `character.edit_any` | `src/routes/characters/update.ts` | non-owner requires `can(role, character.edit_any)` (admin/solo/tester only; creator explicitly excluded). |
| `character.delete_own` | `src/routes/characters/remove.ts` | owner + `can(role, character.delete_own)` OR `can(role, character.delete_any)`. |
| `character.delete_any` | `src/routes/characters/remove.ts` | non-owner requires `can(role, character.delete_any)` (* only). |
| `world.edit_own` | `src/routes/worlds/access.ts` `requireWorldOwner` default caps | owner + `can(role, world.edit_own)` OR `can(role, world.edit_any)`; used by world mutation routes. |
| `world.edit_any` | `src/routes/worlds/access.ts` `requireWorldOwner` default caps | non-owner requires `can(role, world.edit_any)` (* only). |
| `world.delete_own` | `src/routes/worlds/worlds-delete.ts` + `requireWorldOwner` | delete passes `{own: world.delete_own, any: world.delete_any}`. |
| `world.delete_any` | `src/routes/worlds/worlds-delete.ts` + `requireWorldOwner` | non-owner requires `can(role, world.delete_any)` (* only). |
| `world.join` | `src/routes/world-invites.ts` POST `/world-invites/:code/join` | requires `can(role, world.join)`. Cap added to matrix for all authenticated roles except none; `custom` granted world.join to preserve prior auth-only redeem behavior (documented). |
| `world.browse` | no separate cap/route | Covered by existing `world.view` enforcement (`requireWorldAccess` / world list+view routes). No new cap added. |
| `world.moderate` | no route/flow | No world-moderation route/flow exists. No cap/route invented; documented in matrix comment. |
| `admin.backup` | `src/routes/admin/db-backup.ts` | `withPermissionAuth(..., "admin.backup")` on list/create/download/restore/upload. Cap granted only via `*` (same effective roles as before). |

## Notes

- `creator` matrix narrowed to own-scope character/world caps (no `*_any`) to prevent cross-user widening; chat.* retained (chat delete still ownership-gated).
- `admin.world`/`admin.chat`/`admin.character` remain in matrix for existing bypass semantics; any-scope checks use explicit *_any caps where named.
- No finalize/push/rebase/merge. No .plan/tickets/index.json edits.
