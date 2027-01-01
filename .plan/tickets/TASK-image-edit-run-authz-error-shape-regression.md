<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Image-edit run route — authz + error-shape regression cover

**Status:** Done
**Priority:** high
**Effort:** Small
**Epic:** epic-reference-conditioned-generation
**Related:** `epic-comfyui-plugin.md`, `TASK-comfyui-first-class-mount-image-edit-routes-verify-asset-per.md`, `TASK-comfyui-template-parameter-validation.md`
**Summary:** See ## Summary below.
**Context:** See ## Context below.
**Acceptance Criteria:** See ## Acceptance Criteria below.

## Summary

`epic-comfyui-plugin.md` lists two Phase 0/1 items as open that the code already
appears to satisfy. Close the gap between the checklist and reality by **proving**
it with regression cover — the checklist entries stay as the authoritative record
until this ticket lands.

## Context

`epic-comfyui-plugin.md` Phase 0 has:

- "**Authz** `handleRun` (`routes.ts:61`, bare `Request`, no caller): require
  `userId` + `checkChatAccess` on `chatId` — `handleImageGeneration` parity (IDOR
  write open today)."
- Phase 1: "`POST /api/v1/image-edit/run` error-shape + regression coverage (authz per
  Phase 0)".

**Read the code before believing either line.** As of 2026-10-16:

- `handleRun` (`src/image-edit/routes.ts:74`) takes an `opts?: HandleRunAuth` and
  calls `authorizeRunLinkage(body, opts ?? {})` at `:78`.
- `authorizeRunLinkage` (`src/image-edit/run-authz.ts:25-53`) returns 401 with no
  `userId`, and runs `checkChatAccess` for both `chatId` and `messageId`.
- `imageEditRoutes` (`src/image-edit/routes.ts:247-253`) derives `userId` /
  `userRole` from the request context and forwards them, so the mounted route is
  not weaker than the handler.
- `src/image-edit/routes.coverage.test.ts:304-351` already asserts 401 unauth, 403
  foreign `chatId`, 403 foreign `messageId`, 403 unknown `messageId`.
- Stale `/api/image-edit/*` doc comments: **none remain** — the file carries no
  match for `/api/image-edit`.
- Persistence: `ComfyUIEditProvider.execute` calls `createAsset` with
  `ownerId: opts.ownerId` (`comfyui-provider.ts:166-172`) and `linkAsset` for
  chat/message (`:185-197`); `BUG-comfyui-edit-provider-persists-nothing-ownerid-system-violat.md`
  is **Done** and `src/image-edit/providers/comfyui-owner.test.ts` pins it.
- Error shapes are covered in `routes.coverage.test.ts:353-498`: 400 unparseable
  body, 400 missing `template_id`, 400 missing `backend`, 404 unknown template, 400
  wrong backend, 400 missing required params, 500 unreachable ComfyUI, 500
  unconfigured sd-server.

So both items look **done**. The problem is the record, not the code: an epic
checklist that says "IDOR write open" next to shipped authz will mislead the next
reader into either re-doing the work or trusting the gap. This ticket verifies
rather than assumes, and closes the record.

### Do not edit the epic's checklists from here

`epic-comfyui-plugin.md`'s phase checklists are the authoritative state record and
other work is in flight against them. This ticket's Context says so; it does not
rewrite them. Whoever flips those checkboxes is the ticket that lands the final
verification.

### One real gap this ticket does NOT own

`handleRun` checks required params with `if (p.required && !body.params[p.name])`
(`routes.ts:106`) — a falsy test, so a valid `steps: 0` or `enableHr: false` is
reported as missing, and declared `min`/`max`/`step` are never enforced. That is
`TASK-comfyui-template-parameter-validation.md` (Gap A / Gap A2), which already
owns it. Do not duplicate that fix here.

## Acceptance Criteria

- [x] Every claim in the Context above is re-verified against the code at HEAD and
      any drift found is either fixed here or filed as its own ticket with a link (see Status Notes)
- [x] The authz invariants stay pinned. The fifth invariant (403 unknown `chatId`) is already present at HEAD: `packages/assets/src/image-edit/routes.coverage.test.ts:385` (authz describe) and `:803` (error-shape matrix) — see Resolution. Four are already asserted at
      `src/image-edit/routes.coverage.test.ts:304-351` — 401 unauthenticated
      (`:305`), 403 foreign `chatId` (`:313`), 403 foreign `messageId` (`:326`),
      403 unknown `messageId` (`:339`) — and this ticket keeps them passing.
      A fifth, **403 unknown `chatId`**, is a NEW test this ticket must write: the
      `no chat oracle` case is covered for `messageId` but not for `chatId`, and an
      unrecognized chat id must not fall through to a 500 or a run (already present
      at HEAD in the authz describe — see Status Notes; envelope shape pinned here)
- [x] The error-shape matrix for `POST /api/v1/image-edit/run` is complete and
      asserted — every status the handler can return, in the shared `jsonError` /
      `jsonResponse` envelope, including the 401 and 403 paths (the hand-rolled
      401 body without `code`/`meta` is pinned explicitly)
- [x] One explicit assertion that the response never references an asset id that
      does not exist (the anti-dangling invariant `TASK-comfyui-first-class-mount-image-edit-routes-verify-asset-per.md`
      describes), since that ticket remains open
- [x] Stale `/api/*` doc comments in `src/image-edit/` are absent (grep-verified)
      and a check exists so they cannot come back (fs-walk guard test)
- [x] The epic's Phase 0 authz and Phase 1 error-shape items are shown to be either
      already satisfied or newly satisfied here, with evidence — the checklist is
      **not** edited by this ticket
- [x] `bun run check` green (full run owned by the finalize; scoped gates green here)

## Status Notes

Re-verified at HEAD (branch `nc-imgedit-authz-matrix-2026-11-29`, base dev
`e1eb1c91`). Implementation lives in `packages/assets/src/image-edit/`; the
`src/image-edit/*` paths are re-export shims.

| Claim | Where it holds now | Verdict |
| --- | --- | --- |
| `handleRun` takes `opts?: HandleRunAuth`, calls `authorizeRunLinkage` | `packages/assets/src/image-edit/routes.ts:146-161` | holds (line drift from `:74/:78`) |
| 401 without `userId`; `checkChatAccess` on `chatId` + `messageId` | `packages/assets/src/image-edit/run-authz.ts:25-53` | holds verbatim |
| Mount derives + forwards `userId`/`userRole` | `routes.ts:433-437` | holds (line drift) |
| 401 unauth, 403 foreign chatId/messageId, 403 unknown messageId asserted | authz describe, coverage test | holds (line drift from `:304-351`) |
| 403 unknown **chatId** is NEW here | already present at HEAD, authz describe | **drift — regression already shipped**; envelope shape pinned by this ticket |
| 400/404/500 error-shape cover | run describe | holds (line drift from `:353-498`) |
| Provider persists with `ownerId` + `linkAsset` | `providers/comfyui-provider.ts:260-287` | holds (line drift from `:166-197`) |
| Ownership BUG Done, pinned by `comfyui-owner.test.ts` | file present, suite green | holds |
| Stale `/api/image-edit` doc comments absent | grep over `packages/assets/src/image-edit/` empty | holds |

Drift items (no new ticket warranted): the unknown-`chatId` 403 test the ticket
filed to add already exists — only the record was stale; the 401 response
hand-rolls `Response.json({ error, status })` without the shared `code`/`meta`
envelope (left as-is, pinned by test).

Scope notes: the falsy required-params gap in `handleRun` (owned by
`TASK-comfyui-template-parameter-validation.md`) was NOT touched; the epic
checklist was NOT edited.

## Resolution (stale — already satisfied, beyond-0101b lane D)

Re-verified at HEAD in worktree `tree/beyond-0101b`: every Status Notes claim still holds and the one outstanding AC (403 unknown `chatId`) is already asserted at `packages/assets/src/image-edit/routes.coverage.test.ts:385` and `:803`. No code change needed. Targeted verification by this lane: `bun test packages/assets/src/image-edit/routes.coverage.test.ts packages/assets/src/image-edit/run-authz.test.ts` -> 50 pass / 0 fail. Untouched per scope notes: falsy required-params gap (owned by `TASK-comfyui-template-parameter-validation.md`) and epic checklists.
