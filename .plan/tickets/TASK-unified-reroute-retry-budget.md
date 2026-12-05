<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Unified reroute retry budget

**Status:** In Progress
**Priority:** high
**Effort:** Medium
**Epic:** epic-harness-integration

**Summary:** Bound reroute attempts per turn across HTTP, failover and candidate layers.
**Context:** Retry layers multiply, queue failures are terminal, and late quota reports do not block the next attempt.
**Acceptance Criteria:** See ## Acceptance Criteria below.
**Caveats:** Open operator decisions on cap value, 429 backoff and quota freshness.

## Context

`src/generation/providers/anthropic/http.ts:120-136` retries at the HTTP layer,
`src/integrations/harness/call-with-failover.ts:93-150` retries across providers, and
`profile-selector.ts:525-563` retries across candidates; no shared per-turn budget joins them.
A report arriving after admission does not block the next attempt; cap exhaustion has no
named error.

Evidence: `.tmp/research/autorouting-grading-remaining-questions-1205.md` §2, §4 item 8, §5;
`.tmp/research/autorouting-free-models-cross-harness-1205.md` §2 A14.

## Acceptance Criteria

- [ ] Bounded attempts per turn across HTTP, failover and candidates.
- [ ] A quota report arriving after admission blocks the next attempt.
- [ ] Cap exhaustion surfaces a named error.
- [ ] Exact shortlist AC: bounded attempts per turn across HTTP/failover/candidates; a report arriving after admission blocks the next attempt; cap exhaustion surfaces a named error.

## Files likely touched

- `src/generation/providers/anthropic/http.ts`
- `src/integrations/harness/call-with-failover.ts`
- `src/integrations/harness/profile-selector.ts`
- `src/integrations/harness/queue.ts`
- targeted tests

## Verification

- Focused tests for cross-layer cap, late quota report and named exhaustion error.
- `bun run typecheck:backend`.

## Dependencies

- Operator decision (synthesis §5, spend cap): cap amount/window for alias and reroute, and 429 backoff policy.
- Operator decision (synthesis §4 item 8): quota freshness granularity.

## Caveats

- Blocked until the cap/backoff decision is answered.
- Do not change queue failure semantics (terminal by contract).

## Do not build

- No unbounded retries, no new queue retry semantics, no blind 429 backoff policy.

## Source

- `.tmp/research/autorouting-grading-remaining-questions-1205.md` §2, §4 item 8, §5
- `.tmp/research/autorouting-free-models-cross-harness-1205.md` §2 A14

## Operator decision (2026-12-05)

- A6: one shared per-turn budget across HTTP, failover and candidates, with a named exhaustion error; queue failures stay terminal. 429 covers both disable-subagents and wait-until-available. `// TODO(operator, 2026-12-05): apply the manual spend-cap amount/window to alias and reroute; no blind backoff policy.`
