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
- [x] Thread principal: every harness-spawned agent call carries a thread-bound subject; a thread reads its own user's rows and is REFUSED (never redacted) for anyone else's (users.settings BYOK scoping included).
- [x] Secret mount: the thread's own keys are mounted as 0600 files inside the thread dir and handed to the child as a path only; no secret file is written unless the isolation gate allowed the turn; the thread child's env starts from a minimal allowlist, so the SERVER's provider credentials are not inherited, and `scrubEnv` remains the floor.
- [x] FS root = thread dir (cwd AND FS-bridge root), with no admin `additionalDirectories`; `requestRootChange` escalation stays explicit + audited with the thread subject.
- [x] A thread's permission asks are answered on that thread's own child, never on the shared per-profile connection, and a decision is authorized against the ask's owner.
- [x] Tests: cross-user row access denied, secret and SERVER provider keys absent from child env, refused turns write no secret file, escalation audited.
- [ ] `bun run check` green.

**Implementation notes (worktree `feat-harness-thread-principal-1203`):**

- `src/integrations/harness/thread-principal.ts` — resolves the thread subject (`userId:chatId:actorId`) from the chat-participant row, derives the thread directory under the instance state dir, and refuses an unknown user or a non-participant (`chat_not_owned`). The subject is branded `HarnessThreadId` and carried to the child as `HARNESS_THREAD_ID_ENV`.
- `src/integrations/harness/thread-user-scope.ts` — the DATA-layer scope: every read is filtered on the bound user id, so a foreign subject id is refused (`null`), never redacted after the fact. The stored BYOK provider keys are decrypted with the existing BYOK master key.
- `src/integrations/harness/thread-secret-mount.ts` — writes the thread's own keys as files under `<thread dir>/secrets` (mode 0700, sanitized names) and hands the child only the mount path (`HARNESS_SECRET_MOUNT_ENV`). A secret VALUE never enters the child env, argv, logs or audit rows.
- `src/integrations/harness/thread-binding.ts` — composes principal + scope + mount; every failure is a value (`ok: false`), never a throw.
- `src/integrations/harness/isolation-gate.ts` — the admin-only verdict is extended, never weakened: `assertHarnessExecution` still refuses a plain user without a thread binding, refuses a binding whose principal is another user's, and refuses a binding whose mount lives outside the thread directory.
- `src/integrations/harness/{dispatch,profile-selector,runtime,jsonrpc-process,generic-acp}.ts` — the thread scope travels to the spawn: the child cwd is the thread directory, the mount env rides alongside `scrubEnv()` (still the floor), and the thread id is passed to the adapter.
- `src/harness/worktree-scope.ts` + `src/integrations/harness/repo-access/{principal-scope,escalation-rows}.ts` — the escalation audit row now carries the thread subject, so an approval is attributed to the thread, not to the user alone.

**Residuals:**

- No OS-level confinement: the child binary still runs as the server user, so admitting non-admins widens who can drive that binary. The isolation is data-layer + env + workspace roots, not a sandbox.
- The permission routes (`GET/POST /api/v1/harness/permissions*`, the SSE `jobs` stream) stay `requirePermission("admin.system")`, and `listPending()` is unfiltered: a non-admin thread's parked ask is only decidable by an admin, and an admin list shows every principal's ask payload with no owner label. `resolve` now authorizes against the ask's owner, so relaxing the guard is safe — tracked by `TASK-owner-scoped-harness-permission-decide-and-list-surface` (git issue `2276832`).
- The usage ledger stays SHARED across principals (a budget must still bound every principal that spends it); only the breaker is keyed per profile+thread, so a thread's failures never close the profile for admins. Cross-principal ledger accounting is not yet separated.
- `mcpServers` are kept for thread children: an operator-configured MCP server spawned by a thread child inherits `HARNESS_SECRET_MOUNT` + `HARNESS_THREAD_ID` and can read the thread's mounted key files.
- The mount is per-thread, not per-tool-call — a thread still sees the whole mount dir it was given.
- Three size-allow directives moved with the change (queue 260→280, transport 300→310, composition root 270→300) — the thread-scope wiring added code lines to cohesive single-responsibility modules that already carried an allowance above the 250 default.
- `createHarnessDriver` (`src/integrations/harness/driver.ts:75`) has no production caller, so a thread turn cannot reach the driver seam today; if one is added it must carry the thread scope (the composed factory is the only place that holds the thread adapter).
- The scoped check (`bun run check --diff-base dev`) is the outstanding gate.


git issue: 68233a4

## Related Files

- `src/integrations/harness/isolation-gate.ts` (current admin-only verdict to extend, not bypass)
- `src/harness/worktree-scope.ts` (confinement + escalation audit)
- `src/integrations/secrets.ts` (RA-09 plaintext — scoping site)

**Related:** `.tmp/research/harness-capabilities-pre-promotion-2026-12-03.md` (§2.2.6, §4.2), `TASK-per-user-isolation-gate` (Done — extend, do not weaken), `TASK-byok-agent-subject-binding` (Done — refusal posture it preserves), `epic-harness-integration.md`
