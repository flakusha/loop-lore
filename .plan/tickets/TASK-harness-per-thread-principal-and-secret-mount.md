<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness per-thread principal and secret mount

**Status:** In Progress

**Priority:** High
**Effort:** Medium
**Epic:** epic-harness-integration
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Give non-admin users isolated harness threads: one security principal per agent thread, secrets mounted (never env-inherited), FS root = the thread dir. Today the only multi-user answer is refusal (admin-only gate).

**Context:**

Verified 2026-12-03 (parent research §2): `TASK-per-user-isolation-gate` (Done) gates harness execution behind admin/solo via `isolation-gate.ts` — fail-closed, no per-user overrides; `TASK-byok-agent-subject-binding` (Done) keeps the refusal posture for agent-key BYOK. Isolation halves already exist: per-profile `sandboxRoot` (ACP profiles), `scrubEnv()` on spawns, arg-scoped confinement with explicit `requestRootChange` escalation + audit (`src/harness/worktree-scope.ts:5–29`). Missing half, per the external pattern (Vercel per-agent Linux users, TanStack per-thread folder/sandbox with keys invisible to commands, Coder platform controls): the per-THREAD principal + secret mount. BYOK keys are plaintext in `users.settings` (RA-09) — a thread principal must scope which rows resolve, not just redact at the admin edge. This ticket decides the posture change (non-admin threads allowed under isolation) AND implements the two halves; either half alone re-opens the refusal bypass.

**Decision:** A non-admin harness thread is admitted **iff** its per-thread principal resolves (the thread's chat participant is the subject) **and** its secret mount holds (the thread's own BYOK keys, mounted as files inside the thread directory); the admin-only verdict stays the fallback whenever either half does not hold. Recorded in the code (`src/integrations/harness/isolation-gate.ts` — `HarnessThreadBinding` + `admitThreadBinding`), in this ticket and in `CHANGELOG.md` (operator-facing).

**Acceptance Criteria:**

- [x] Decision recorded: non-admin harness threads allowed iff per-thread principal + mount hold; admin-only remains the fallback when they cannot.
- [x] Thread principal: every harness-spawned agent call carries a thread-bound subject; no thread reaches another user DB rows (users.settings BYOK scoping included, not just redaction).
- [x] Secret mount: thread secrets mounted into the spawn context, never inherited process env; `scrubEnv` remains the floor.
- [x] FS root = thread dir; `requestRootChange` escalation stays explicit + audited.
- [x] Tests: cross-user row access denied, secret absent from child env, escalation audited.
- [ ] `bun run check` green.

**Implementation notes (worktree `feat-harness-thread-principal-1203`):**

- `src/integrations/harness/thread-principal.ts` — resolves the thread subject (`userId:chatId:actorId`) from the chat-participant row, derives the thread directory under the instance state dir, and refuses an unknown user or a non-participant (`chat_not_owned`). The subject is branded `HarnessThreadId` and carried to the child as `HARNESS_THREAD_ID_ENV`.
- `src/integrations/harness/thread-user-scope.ts` — the DATA-layer scope: every read is filtered on the bound user id, so a foreign subject id is refused (`null`), never redacted after the fact. The stored BYOK provider keys are decrypted with the existing BYOK master key.
- `src/integrations/harness/thread-secret-mount.ts` — writes the thread's own keys as files under `<thread dir>/secrets` (mode 0700, sanitized names) and hands the child only the mount path (`HARNESS_SECRET_MOUNT_ENV`). A secret VALUE never enters the child env, argv, logs or audit rows.
- `src/integrations/harness/thread-binding.ts` — composes principal + scope + mount; every failure is a value (`ok: false`), never a throw.
- `src/integrations/harness/isolation-gate.ts` — the admin-only verdict is extended, never weakened: `assertHarnessExecution` still refuses a plain user without a thread binding, refuses a binding whose principal is another user's, and refuses a binding whose mount lives outside the thread directory.
- `src/integrations/harness/{dispatch,profile-selector,runtime,jsonrpc-process,generic-acp}.ts` — the thread scope travels to the spawn: the child cwd is the thread directory, the mount env rides alongside `scrubEnv()` (still the floor), and the thread id is passed to the adapter.
- `src/harness/worktree-scope.ts` + `src/integrations/harness/repo-access/{principal-scope,escalation-rows}.ts` — the escalation audit row now carries the thread subject, so an approval is attributed to the thread, not to the user alone.

**Residuals:** the scoped check (`bun run check --diff-base dev`) is the only outstanding gate; the mount is per-thread but not yet per-tool-call — a thread still sees the whole mount dir it was given.


git issue: 68233a4

## Related Files

- `src/integrations/harness/isolation-gate.ts` (current admin-only verdict to extend, not bypass)
- `src/harness/worktree-scope.ts` (confinement + escalation audit)
- `src/integrations/secrets.ts` (RA-09 plaintext — scoping site)

**Related:** `.tmp/research/harness-capabilities-pre-promotion-2026-12-03.md` (§2.2.6, §4.2), `TASK-per-user-isolation-gate` (Done — extend, do not weaken), `TASK-byok-agent-subject-binding` (Done — refusal posture it preserves), `epic-harness-integration.md`
