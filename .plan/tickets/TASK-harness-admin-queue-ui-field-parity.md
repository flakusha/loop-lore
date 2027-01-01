<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness admin queue UI field parity

**Type:** TASK
**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-external-harness-acp
**Created:** 2026-12-05
**Updated:** 2026-12-05
**Author:** config-parity-1205 lane
**Branch:** config-parity-1205
**Tags:** harness, queue, admin-ui, api-parity
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** Bring the Harness Queue admin form up to the enqueue API contract: the route accepts `profile`, `prompt`, `chatId`, `actorId`, `turnKey?`, `model?`, `priority?`, `deadline?`, `worktreeRef?`, `batchId?`, while the UI sends only the first four.

**Context:** `src/routes/harness/queue.ts` defines the wider enqueue body; `src/frontend/alpine/admin-harness-queue.ts` enqueues a narrow subset. Operators cannot set model, priority, deadline, worktree or batch from the UI even though the server supports them. Every added field is a potential authorization/replay surface, so the ticket pairs UI parity with validation rather than blindly forwarding form data.

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] Each API enqueue field is classified: exposed in the UI, or intentionally UI-hidden with reason/owner in the config-surface manifest.
- [ ] Exposed fields reuse the route's existing schema/validation (bounded priority, finite future deadline, valid worktreeRef, unique turnKey semantics); invalid input fails before enqueue.
- [ ] `actorId` continues to come from the authenticated principal, not a user-editable field; no new principal-spoofing path.
- [ ] A targeted test pins the request body for both the minimal and the full form, including rejection of an invalid optional field.
- [ ] Queue list/cancel behavior is unchanged.

git issue: cfec885


## Evidence

- `.tmp/research/tui-harness-frontend-configurability-parity-2026-12-05.md:74` (accepted fields vs UI fields), `:98` (under-specified UI).
- `src/routes/harness/queue.ts`, `src/frontend/alpine/admin-harness-queue.ts`, `src/views/admin.html` (`admin-tab-harness-queue`).

## Related

- `TASK-config-surface-manifest-and-drift-gate.md`, `TASK-config-parity-secret-non-exposure.md`.

## Non-goals

- No new queue endpoint, no change to dispatch/claim concurrency semantics.
- No TUI queue implementation in this ticket.