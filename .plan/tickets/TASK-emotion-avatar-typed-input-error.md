<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Emotion avatar typed input error boundary

**Status:** Done
**Priority:** high
**Effort:** Small
**Epic:** epic-route-error-boundaries-1228p.md
**Related:** `TASK-federation-typed-reservation-rejections.md`, `TASK-wardrobe-binding-error-typing-and-location-403.md`
**Tags:** avatars, wardrobe, routes, errors
**Caveats:** unexpected failures return static 500 and log server-side; `emotion-avatar-seed-routes.test.ts` mock does not export the new error class (success paths only); ticket-index sync deferred to post-merge

**Summary:**
Introduce `EmotionAvatarInputError` for the two expected
`startBatchGeneration` refusals and catch only that for curated 400 responses
in the emotion-avatar and wardrobe-avatar generation routes; route every
other throw through `internalError` static 500.

**Context:**
Plan slice S2 from `.tmp/intercom/PLAN-next-cycle-1228p.md`. Every
`startBatchGeneration` throw — including DB/driver failures — was relabelled
400 while echoing raw `error.message`. Shares the `internalError` static-500
convention with the federation and wardrobe typed-error slices. Ticket-index
reconciliation is deferred to post-merge (linked worktree; no `giwt sync` run).

**Acceptance Criteria:**

- [x] `EmotionAvatarInputError` exported and thrown for missing base avatar
      and foreign-owner base avatar, with existing messages preserved
- [x] Only `EmotionAvatarInputError` maps to curated 400 in
      `character-emotion-avatars.ts` (start batch + regenerate) and
      `wardrobe-avatars.ts` (`startGenerationJob`)
- [x] Other failures log via `internalError` and return static 500
- [x] `500: ErrorResponse` added to both generation response maps
- [x] Regression tests cover typed-400, unexpected-500 and proxy-DB driver
      failure with no SQL/table text leaking
- [x] Targeted tests, backend typecheck, dprint and eslint green; file-size
      check passes without a `size-allow` change

## Resolution

Shipped in `eb6cb29987af7954b3aab43a9bea78e7e1c86a87`
(`fix(avatars): return 400 only for emotion avatar input errors`). Root cause:
`EmotionAvatarService.startBatchGeneration` threw plain `Error` for expected
domain refusals, so routes caught every throw as 400 and echoed raw
`error.message`. Fixed with typed `EmotionAvatarInputError`, typed-only 400
mapping, `internalError` logging and static 500 for all other failures.

Verification (from `.tmp/intercom/FIXED-next-cycle-1228p-L2-emotion-avatar.md`):
targeted `bun test --isolate` → 63 pass / 0 fail across 4 files; adjacent
route/service suites → 64 pass / 0 fail across 5 files;
`bun run typecheck:backend` exit 0; dprint and eslint clean; file-size check
passed. Evidence: `.tmp/intercom/FIXED-next-cycle-1228p-L2-emotion-avatar.md`.
Ticket-index sync deferred to post-merge.