<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Session-sticky provider affinity (safe fallback)

**Status:** Not Started
**Priority:** medium
**Epic:** epic-model-rankings-history
**Effort:** Medium
**Summary:** Prefer last-successful eligible provider/model for the same chat/session for a TTL, without overriding hard gates or explicit pins.
**Context:** Session-sticky last-successful provider/model preference with TTL and hard-gate fallback.
**Acceptance Criteria:** See ## Acceptance Criteria below.

## Context

Cache-residency tie-break is a local hint; there is no session-sticky provider affinity to reduce unnecessary provider/model churn when a prior choice was healthy and eligible.

Evidence:
- `src/generation/routing/router.ts:60-100` — process-local cache hint map exists (worktree P7).
- `src/generation/providers/registry.ts:176-239` — failover list selection path.
- `src/integrations/harness/profile-selector.ts:255-344` — hard gates and explicit pin semantics.
- `.tmp/research/model-grading-autorouting-external-landscape-2026-12-05.md` — gap: session affinity.

## Proposed change

- Record last-successful eligible provider/model per chat/session key with TTL.
- Prefer that candidate when still eligible and within TTL.
- Never override explicit pin/hard gates; unhealthy/ineligible falls back to normal selection.

## Files likely touched

git issue: 2ae10a4


- `src/generation/providers/registry.ts` or routing wrapper
- `src/generation/routing/router.ts` (hint/affinity helper)
- harness selector equivalent (optional, scoped)
- tests

## Acceptance Criteria

- [ ] Same chat/session prefers last-successful eligible provider/model within TTL.
- [ ] Explicit pin/hard gates (ToS/probe/capability/ledger/breaker/injection/role re-check) are never overridden.
- [ ] Unhealthy/ineligible/expired affinity falls back normally.
- [ ] Default behavior unchanged when feature disabled.

## Verification

- Targeted unit/integration tests for TTL, ineligible fallback, and explicit-pin precedence.

## Risks / anti-goals

- Risk: sticky choice hides better candidate. Mitigation: TTL + hard-gate/health fallback.
- Anti-goal: no permanent pinning.

## Dependencies

- Depends on cache tie-break policy/T10 decision.

## Default-off / kill-switch / privacy

- [INFERENCE] Flag name: `routing.sessionAffinity.enabled` default off.
- Kill-switch disables preference.
- Stores only provider/model/chat-session key metadata; no content.

## Caveats

- [INFERENCE] Session key definition must avoid PII and be bounded.

## Do not build

- No cross-user affinity, no permanent lock-in.

## Source

- `.tmp/research/model-grading-gaps-1-2-6-2026-12-05.md`
- `.tmp/research/model-grading-gaps-4-3-5-2026-12-05.md`
- `.tmp/research/model-grading-autorouting-external-landscape-2026-12-05.md`
