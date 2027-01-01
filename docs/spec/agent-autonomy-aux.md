<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

> High-level notes — may drift from implementation. Authoritative source is `src/` and AGENTS.md.

# Agent / Autonomy / Aux Index

Status: shipped index (2026-12-16), not aspirational design. One combined page
for three medium surfaces that are often conflated; the sections below are
deliberately separate. In particular, *autonomy* here is world-simulation
pacing (NPC/world ticks), not the RSI agent API, and *aux* is a shared
auxiliary-LLM runner — neither is the agent API.

## 1. Agent API (RSI) — `src/agent/`

| Surface | Entry point | Notes |
| --- | --- | --- |
| Router | `src/agent/api/router.ts:66` (`agentApiRoutes`, mounts `/api/v1/agent/*`) | `GET /agent/whoami` identity probe plus scoped sub-routes (`src/agent/api/router.ts:8-15`): worktree spawn (`agent:worktree`), check stream over SSE (`agent:check`), ticket lifecycle/tasks (`agent:tickets`), commit + finalize via pinned giwt only (`agent:commit` / `agent:finalize`). |
| Rate budget | `src/agent/api/router.ts:17-19` | 60 req/min per token and 600 req/min global. |
| Auth guard + audit trail | `src/agent/api/auth.ts` (`requireAgentToken`, imported at `src/agent/api/router.ts:25`); `src/agent/audit.ts:50` (`recordAgentAction`), `:86` (`finalizeAgentAction`) | Audit rows store only a 16-char SHA-256 digest of the bearer — a raw token must never reach the audit module (`src/agent/audit.ts:5-9`). Writes are best-effort and swallowed on failure (`:8-9`). |
| Sub-route modules | `src/agent/api/worktree.ts`, `check.ts`, `tasks.ts`, `tickets.ts`, `commit.ts`, `finalize.ts`, `queue.ts`, `gc.ts`, `sandbox.ts`, `secret-scan.ts` | Each hangs off the router above under its own `agent:*` scope. |
| Cleanup | `src/agent/cleanup.ts` | Agent-action cleanup beside the audit sink. |

Operator runbook: [`docs/ops/agent-api.md`](../ops/agent-api.md) — scoped
`llra_` tokens, whoami/worktree/check SSE, admin mint/revoke.

## 2. Autonomy (world pacing) — `src/autonomy/`

| Surface | Entry point | Notes |
| --- | --- | --- |
| Config resolution + presets | `src/autonomy/config/index.ts:10` (`PRESETS`, `SHIPPED_PRESETS`), `:11` (`resolveAutonomyConfig`, `resolveAutonomyLayers`) | Pure module: no scheduler/governor/tick-driver deps (`src/autonomy/config/index.ts:6-8`). |
| Scheduler | `src/autonomy/scheduler/index.ts:47` (`AutonomyScheduler`) | Pure module: no singleton, no `setInterval`, no cron — the caller owns the instance and decides when `tickOnce` happens (`src/autonomy/scheduler/index.ts:7-9`). Ordering/cursor semantics: `src/autonomy/scheduler/README.md`. |
| Rate governor | `src/autonomy/governor/index.ts:55` (`AutonomyGovernor`); `LIMIT_CATALOG` re-exported at `:28` | Gate sequence config-resolve → read row → window check → upsert; emits `governor.budget.exceeded` once per denial (`src/autonomy/governor/index.ts:6-10`). Kill-switch, cache, caps, and deny modules sit beside it. |
| Dispatch targets | `src/autonomy/dispatch/bdi-dispatch.ts`, `gm-beat-dispatch.ts`, `travel-dispatch.ts`, `workflow-dag-dispatch.ts`, `discovery-trade-dispatch.ts` (+ due-selection in `bdi-due.ts`) | The scheduler owns none of the target logic; targets register into the tick (`src/autonomy/scheduler/index.ts:11-16`). |
| Seeded RNG | `src/autonomy/rng.ts` | Per-tick derivation; see the determinism spec below. |

Determinism contract: [`docs/spec/autonomy-determinism.md`](autonomy-determinism.md)
(deterministic vs seeded-nondeterministic tiers), plus
[`docs/spec/scheduler.md`](scheduler.md).

## 3. Aux pipeline (auxiliary LLM calls) — `src/aux-pipeline/`

| Surface | Entry point | Notes |
| --- | --- | --- |
| Barrel / public API | `src/aux-pipeline/index.ts:20` (`callAux`), `:10-19` (prompt constants), `:21-24` (classification task registry) | One policy for every AUX call: fast, cheap, deterministic, time-boxed, BYO-aware, telemetry-tracked (`src/aux-pipeline/index.ts:5-8`). |
| Runner | `src/aux-pipeline/runner.ts:96` (`callAux`); defaults at `:35-38` | Default 2000 ms timeout, temperature 0, max 100 tokens; telemetry event `aux.call`. |
| Classification tasks | `src/aux-pipeline/template-registry.ts`, `task-detect.ts`, `decision-registry.ts`, `class-template-select.ts` | Named classification tasks layered over the same runner. |
| Eval harness | `src/aux-pipeline/eval/cli.ts`, `corpus.ts`, `score.ts`, `runner.ts` | Offline scoring over a fixed corpus; not part of the request path. |

## Open / gaps

- [`docs/spec/use-case-agentic-workspace.md`](use-case-agentic-workspace.md) is
  an aspirational design note (entity mapping, proposed tool categories) — it
  is **not** a description of the shipped `src/agent/` API above. Do not cite
  it as current state.
- Autonomy determinism edges that are intentionally out of contract (LLM
  dispatch, `BudgetCache` TTL exclusion) are recorded in
  [`docs/spec/autonomy-determinism.md`](autonomy-determinism.md), not relitigated here.

## Related docs

- [`docs/ops/agent-api.md`](../ops/agent-api.md) — RSI agent API runbook
- [`docs/spec/autonomy-determinism.md`](autonomy-determinism.md) — reproducibility contract for `src/autonomy/`
- [`docs/spec/scheduler.md`](scheduler.md) — scheduler design companion
- [`docs/spec/use-case-agentic-workspace.md`](use-case-agentic-workspace.md) — aspirational only (see Open/gaps)
