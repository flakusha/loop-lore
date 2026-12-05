<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: Free model id pinned into wrong flavor

**Status:** Done
**Priority:** high
**Effort:** Small
**Epic:** epic-external-harness-acp

**Summary:** Validate pinned model ids against the target harness flavor's advertised list before spawn, failing closed on mismatches.
**Context:** OpenCode Zen free ids are `provider/model` values of the ACP `model` option; other flavors rewrite, reject or ignore them.
**Acceptance Criteria:** See ## Acceptance Criteria below.
**Caveats:** Fail-closed validator only; no terminal-auth or credential work here.

## Context

Per-flavor model wiring is heterogeneous (`src/integrations/harness/opencode.ts:7-13`,
`codex.ts:8-16`, `antigravity.ts:7-13`, `claude-code.ts:12-22`, `hermes.ts:20-37`,
`openclaw.ts:12-26`, `generic-acp.ts:219-223,265-270`). A wrong-prefix free id fails at
`profile-selector.ts:325-328` (`model_not_allowed`), at the wire (`generic-acp.ts:247-253`),
gets stripped/translated, or is silently a no-op (`openclaw.ts:61-63`). Sibling worktree
`tree/harness-model-auth-gates-1205` carries a signed implementation (`3760697d8`,
`model-id-gate.ts`) — worktree-only, **not shipped**. The assignment also mentioned an
uncommitted attempt in `tree/free-tier-autorouting-1205`; its files do not carry the new
modules, so verify current state before starting.

Evidence: `.tmp/research/autorouting-free-models-cross-harness-1205.md` §3.7-3.8, §5, §6 Q2;
`.tmp/research/autorouting-grading-remaining-questions-1205.md` §4 item 2.

## Acceptance Criteria

- [ ] Id validated against the target flavor's advertised list before spawn; all 7 flavors return an actionable reason code.
- [ ] An `opencode/...` id is accepted only if that session advertised it.
- [ ] Wrong-prefix free id returns an actionable reason for omp, opencode, codex, claude-code, hermes, antigravity and openclaw.
- [ ] Exact shortlist AC: id validated against the target flavor's advertised list before spawn; all 7 flavors return an actionable reason code; an `opencode/...` id is accepted only if that session advertised it.

## Files likely touched

- `src/integrations/harness/profile-selector.ts`
- shared pure validator at the ACP seam
- targeted tests for all seven flavors

## Verification

- Focused deterministic tests for every flavor and reason code.
- `bun run typecheck:backend`.

## Dependencies

- No operator decision — fail closed (free lane §6 Q2; synthesis §4 item 2).

## Caveats

- Sibling worktree implementation is signed but worktree-only; do not claim shipped.
- An empty advertised list (openclaw) must preserve the existing no-op model surface.

## Do not build

- No new flavors, no vendor-specific id allowlist, no terminal-auth capability.

## Source

- `.tmp/research/autorouting-free-models-cross-harness-1205.md` §3.7-3.8, §5, §6 Q2
- `.tmp/research/autorouting-grading-remaining-questions-1205.md` §4 item 2
**Resolution:** Already fixed on dev by landings d8fe9d18f, dd5d1bf26.
