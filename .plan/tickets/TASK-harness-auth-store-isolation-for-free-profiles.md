<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Harness auth-store isolation for free profiles

**Status:** In Progress
**Priority:** high
**Effort:** Large
**Epic:** epic-external-harness-acp

**Summary:** Document and enforce the harness login-account scope for free profiles.
**Context:** loop-lore isolates child env/secrets, but the harness's own login store is external.
**Acceptance Criteria:** See ## Acceptance Criteria below.
**Caveats:** Open operator decision on isolation vs single-account declaration.

## Context

`src/integrations/harness/thread-secret-mount.ts:7-13,51-79` writes per-thread 0600 secret
files and passes only a mount path; `generic-acp.ts:584-589` applies a minimal env. The
harness login store (`opencode auth login`) lives outside that env and is likely shared
(free lane §3.10 `[INFERENCE]`). No account-scope contract exists.

Evidence: `.tmp/research/autorouting-free-models-cross-harness-1205.md` §3.10, §5, §6 Q6;
`.tmp/research/autorouting-grading-remaining-questions-1205.md` §4 item 5, §5.

## Acceptance Criteria

- [ ] Documented account scope (per thread/profile vs single shared account).
- [ ] Two threads cannot silently use different free accounts unless explicitly configured.
- [ ] No credential in env, argv or audit rows.
- [ ] Exact shortlist AC: documented account scope; two threads cannot silently use different accounts unless allowed; no credential in env/argv/audit.

## Files likely touched

- `src/integrations/harness/generic-acp.ts`
- `src/integrations/harness/thread-secret-mount.ts`
- setup/admin documentation
- targeted tests

## Verification

- Focused tests for scope declaration and credential-free env/argv.
- `bun run typecheck:backend`.

## Dependencies

- Operator decision (synthesis §5, auth-store scope): isolate the harness login store per thread/profile, or declare a single shared account.
- Operator decision (free lane §6 Q6): same scope question for free accounts.

## Caveats

- Blocked until account scope is decided.
- `[INFERENCE]`: external login-store sharing was not probed.

## Do not build

- No credential minting, no login UI, no change to the existing child-env secret mount.

## Source

- `.tmp/research/autorouting-free-models-cross-harness-1205.md` §3.10, §5, §6 Q6
- `.tmp/research/autorouting-grading-remaining-questions-1205.md` §4 item 5, §5

## Operator decision (2026-12-05)

- A2: isolated auth store per profile/thread; two threads cannot silently use different free accounts or a shared account unless explicitly configured.
- B7: ACP profile credentials are file-only with a redacted view and no DB overrides; no credential in env, argv or audit rows.
