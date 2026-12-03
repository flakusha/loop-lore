<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness per-thread principal and secret mount

**Status:** Not Started

**Git Issue:** none — decision pending, see TASK-harness-git-issue-registry-push-or-drop
**Priority:** High
**Effort:** Medium
**Epic:** epic-harness-integration
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Give non-admin users isolated harness threads: one security principal per agent thread, secrets mounted (never env-inherited), FS root = the thread dir. Today the only multi-user answer is refusal (admin-only gate).

**Context:**

Verified 2026-12-03 (parent research §2): `TASK-per-user-isolation-gate` (Done) gates harness execution behind admin/solo via `isolation-gate.ts` — fail-closed, no per-user overrides; `TASK-byok-agent-subject-binding` (Done) keeps the refusal posture for agent-key BYOK. Isolation halves already exist: per-profile `sandboxRoot` (ACP profiles), `scrubEnv()` on spawns, arg-scoped confinement with explicit `requestRootChange` escalation + audit (`src/harness/worktree-scope.ts:5–29`). Missing half, per the external pattern (Vercel per-agent Linux users, TanStack per-thread folder/sandbox with keys invisible to commands, Coder platform controls): the per-THREAD principal + secret mount. BYOK keys are plaintext in `users.settings` (RA-09) — a thread principal must scope which rows resolve, not just redact at the admin edge. This ticket decides the posture change (non-admin threads allowed under isolation) AND implements the two halves; either half alone re-opens the refusal bypass.

**Acceptance Criteria:**

- [ ] Decision recorded: non-admin harness threads allowed iff per-thread principal + mount hold; admin-only remains the fallback when they cannot.
- [ ] Thread principal: every harness-spawned agent call carries a thread-bound subject; no thread reaches another user DB rows (users.settings BYOK scoping included, not just redaction).
- [ ] Secret mount: thread secrets mounted into the spawn context, never inherited process env; `scrubEnv` remains the floor.
- [ ] FS root = thread dir; `requestRootChange` escalation stays explicit + audited.
- [ ] Tests: cross-user row access denied, secret absent from child env, escalation audited.
- [ ] `bun run check` green.

## Related Files

- `src/integrations/harness/isolation-gate.ts` (current admin-only verdict to extend, not bypass)
- `src/harness/worktree-scope.ts` (confinement + escalation audit)
- `src/integrations/secrets.ts` (RA-09 plaintext — scoping site)

**Related:** `.tmp/research/harness-capabilities-pre-promotion-2026-12-03.md` (§2.2.6, §4.2), `TASK-per-user-isolation-gate` (Done — extend, do not weaken), `TASK-byok-agent-subject-binding` (Done — refusal posture it preserves), `epic-harness-integration.md`
