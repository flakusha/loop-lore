<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Assistant budget and loop guards (per-session counters, repeat-call detection)

**Status:** In Progress
**Priority:** high
**Effort:** Medium
**Epic:** epic-agentic-integration-mcp-acp
**Tags:** harness, assistant, budget, loop-prevention
**Summary:** Per-session budgets (max tool calls, max output bytes, max wall time) plus repeat-call loop detection (confirm at N repeats, hard stop at M with escalation), returning a structured `budget_exceeded` result and notifying the parent for subagents.
**Context:** Verified baseline (`.tmp/research/harness-assistant-tooling-plan-2026-11-27.md` § Budgeting and loop prevention): per-tool limits already exist in `ToolLimits` (`src/assistant/capabilities.ts`); what is missing is the per-session layer. Neighbors, not duplicates: `TASK-harness-budget-prognosis-and-execution-order` is a plan-only execution-order ranking for the old harness queue wave (different "budget" — routing policy, not runtime guards); `TASK-harness-subagent-delegation` covers governor deny-by-default budgets on spawn + one-shot child budgets (this ticket is the runtime per-session counter + loop detector that the governor and every spawn path consult; do not rebuild spawn gating here). Reuse provider-side `usage-ledger` (rpm/tokens per day) for ACP profiles; the assistant side needs a small in-memory per-session counter.
**Acceptance Criteria:** See ## Acceptance Criteria below.

## Acceptance Criteria

- [x] Per-session budget: max tool calls, max output bytes, max wall time, enforced on top of existing per-tool `ToolLimits`; counters are in-memory per session (no DB; exec-log/intercom persistence only via existing rows if needed). — shipped as `SessionBudget` (`src/assistant/session-budget.ts`): 200 calls / 4 MB output over a rolling 15-minute window (window rolls, never sticks).
- [x] Loop prevention: detect repeated identical tool calls (same name + args); require confirmation after N repeats, hard stop at M with escalation to parent/user. — confirm-at-3 advisory / stop-past-5 hard, agent-origin calls only (`countRepeats: origin !== "slash-command"` in the guard pipeline); structured `budget_exceeded` verdicts.
- [ ] Escalation: on exhaustion return a structured `budget_exceeded` result; for subagents notify the parent, for top-level prompt the user. Provider-based limits reuse `usage-ledger` for ACP profiles. — structured result shipped; parent-notification and usage-ledger reuse remain open.
- [x] Unit tests: counter enforcement (calls/bytes/time), repeat detection thresholds (confirm-at-N, stop-at-M), `budget_exceeded` shape, parent-notification path. Governor/spawn paths consult the same guard (no parallel budget system). — 13 unit tests (`session-budget.test.ts`) + 4 pipeline integration tests (`guard/pipeline.test.ts`); governor/spawn consultation remains open.

## Related Files

- `src/assistant/capabilities.ts` (`ToolLimits`), `src/autonomy/governor/` (budget gate)
- `src/integrations/harness/queue.ts` (usage-ledger consumer pattern), `TASK-harness-subagent-delegation` (spawn-side budgets)

*Sync pending: no git issue yet — register via `giwt ticket` / `bun run plan:sync`.*


git issue: cb2e68c
