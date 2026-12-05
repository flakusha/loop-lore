<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: ACP authenticate auth_required handling

**Status:** In Progress
**Priority:** high
**Effort:** Medium
**Epic:** epic-external-harness-acp

**Summary:** Make an unauthenticated free-model turn yield a typed `auth_required` error and define the terminal-auth capability policy.
**Context:** OpenCode reuses `opencode auth login` and offers `opencode-login` via ACP `authenticate`; loop-lore advertises no auth capability and has no handler.
**Acceptance Criteria:** See ## Acceptance Criteria below.
**Caveats:** Open operator decision on auth-store scope; no credentials may reach logs or audit.

## Context

`src/integrations/harness/generic-acp.ts:632-645` advertises only `fs` and
`elicitation.form`; no adapter handles `authenticate` and raw `auth_required` wire text would
surface as a generic failure (free lane §3.9 `[INFERENCE]`). Vendor contract:
https://opencode.ai/docs/cli/acp.md §Authentication (fetched 2026-12-05). Sibling worktree
`tree/harness-model-auth-gates-1205` has a signed partial implementation (`3760697d8`,
credential-free typed `HarnessAuthRequiredError`, no terminal-auth handler) — worktree-only,
not shipped. The assignment also cited an uncommitted attempt in
`tree/free-tier-autorouting-1205`; verify before starting.

Evidence: `.tmp/research/autorouting-free-models-cross-harness-1205.md` §3.9, §5, §6 Q3;
`.tmp/research/autorouting-grading-remaining-questions-1205.md` §4 item 3, §5.

## Acceptance Criteria

- [ ] `auth_required` produces a typed, actionable error; no generic failure.
- [ ] Credentials never appear in logs or audit rows.
- [ ] An opted-in terminal-auth capability follows the vendor contract.
- [ ] Exact shortlist AC: `auth_required` produces a typed actionable error; no credential in logs/audit; opted-in terminal-auth follows the vendor contract.

## Files likely touched

- `src/integrations/harness/generic-acp.ts`
- `src/integrations/harness/adapter-types.ts`
- `src/integrations/harness/dispatch.ts`
- targeted tests

## Verification

- Focused wire-marker and dispatch-mapping tests.
- `bun run typecheck:backend`.

## Dependencies

- Operator decision (synthesis §5, auth-store scope): per-thread/per-profile harness auth isolation vs one shared account.
- Operator decision (free lane §6 Q3): advertise terminal-auth, or document out-of-band `opencode auth login` only?

## Caveats

- Blocked until auth-store scope and terminal-auth policy are answered.
- `[INFERENCE]`: absent handler currently causes a generic failure; wire behavior not probed.

## Do not build

- No credential collection or login UI; no raw wire text in errors/logs; no out-of-band login change.

## Source

- `.tmp/research/autorouting-free-models-cross-harness-1205.md` §3.9, §5, §6 Q3
- `.tmp/research/autorouting-grading-remaining-questions-1205.md` §4 item 3, §5

## Operator decision (2026-12-05)

- A2: harness auth store is isolated; no shared-account fallback.
- A4: typed caller field is authoritative for the typed `auth_required` error; message classification is a low-priority stub. `// TODO(operator, 2026-12-05): implement message classification for auth_required wire text; typed caller field carries the error meanwhile.`
- B7: ACP profile credentials are file-only with a redacted view and no DB overrides; no credential in env, argv, logs or audit rows.
