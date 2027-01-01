<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Model-level free-tier restriction gate

**Status:** In Progress
**Priority:** medium
**Effort:** Medium
**Epic:** epic-external-harness-acp

**Summary:** Default-deny free model ids until the client-restriction acknowledgement is recorded.
**Context:** Usage classes are flavor-level; the vendor limits free ids to its own client.
**Acceptance Criteria:** See ## Acceptance Criteria below.
**Caveats:** Open operator decision on acknowledgement granularity.

## Context

`src/integrations/harness/provider-tos.ts:25` has only
`subscription-backed|local|api`; opencode/hermes/openclaw/omp are ungated `api,local`
(`:57-66,83-96`), while codex/claude-code/antigravity are gated (`:67-76,101-105`).
The vendor states "Free-tier chat models require OpenCode; use paid models or Go from other
clients" (https://opencode.ai/docs/zen, fetched 2026-12-05), which is a per-model,
client-restricted condition absent from the usage classes.

Evidence: `.tmp/research/autorouting-free-models-cross-harness-1205.md` §3.8, §5, §6 Q5;
`.tmp/research/autorouting-grading-remaining-questions-1205.md` §4 item 4, §5.

## Acceptance Criteria

- [ ] Default deny for free ids without acknowledgement.
- [ ] Acknowledgement stored with flavor, model and version.
- [ ] Audit row written; no free dispatch before acknowledgement.
- [ ] Exact shortlist AC: default deny for free ids without ack; ack stored with flavor/model/version; audit row written.

## Files likely touched

- `src/integrations/harness/provider-tos.ts`
- `src/integrations/harness/profile-selector.ts`
- admin acknowledgement surface + audit store
- targeted tests

## Verification

- Focused tests for unacknowledged denial, per-model storage and audit row.
- `bun run typecheck:backend`.

## Dependencies

- Operator decision (synthesis §5, ToS): one-time global acknowledgement vs per-model/per-flavour acknowledgement.
- Operator decision (free lane §6 Q5): one-time admin acknowledgement enough, or per-model per-flavor?

## Caveats

- Blocked until acknowledgement granularity is decided.
- No ToS legality assessment was made in the research.

## Do not build

- No new general ToS policy engine; no legal determination; no implicit acknowledgement on discovery.

## Source

- `.tmp/research/autorouting-free-models-cross-harness-1205.md` §3.8, §5, §6 Q5
- `.tmp/research/autorouting-grading-remaining-questions-1205.md` §4 item 4, §5

## Operator decision (2026-12-05)

- A3: acknowledgement is per model/flavor/version; default deny until the tuple is recorded and audited. `// TODO(operator, 2026-12-05): revisit a unified acknowledgement approach only after e2e confirmation of the per-model/flavor/version flow.`
