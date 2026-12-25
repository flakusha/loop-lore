<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Inter-agent messaging lanes (claim/release, scoped subagents, ACP fan-out)

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-agentic-integration-mcp-acp
**Tags:** harness, assistant, subagent, messaging, coordination
**Summary:** Process-local inter-agent messaging: `spawn_subagent` with scoped tool subsets, `claim_lane`/`release_lane` mapped to the `.tmp/intercom/LANE-*.md` convention, request/response with correlation ids, default-deny lateral and nested spawns, ACP fan-out via the outbound client, and a global in-flight cap.
**Context:** Verified baseline (`.tmp/research/harness-assistant-tooling-plan-2026-11-27.md` §§ Subagent/lane coordination tools, Inter-agent messaging): no DB needed — coordination is process-local, persisted only via existing exec-log/intercom files. Neighbors, not duplicates: `TASK-harness-subagent-delegation` owns `delegate_task` (list/steer/stop, batch, depth-derived roles) layered above TurnManager — this ticket owns the *messaging* envelope around it (correlation ids, lane claims, deny-defaults, caps); `TASK-harness-multi-agent-turn-queue` owns the harness-profile turn queue (Option C assistant-participant flavor still open — lane claims must not reimplement the queue). For Main↔main (other instance) reuse the existing federation `POST /api/peer-work/run` — never invent a new protocol. Giwt-adjacent wrappers (`giwt_doc_parse`, `giwt_task_list`, `giwt_finalize_check`) are explicitly out of scope here (need giwt API docs per the companion research file first).
**Acceptance Criteria:** See ## Acceptance Criteria below.

## Acceptance Criteria

- [ ] `spawn_subagent(task, scope, allowedTools)` scoped-subset runner returning a handle (subset rule reuses the tool-registry ticket: read-only by default, write needs explicit grant); `claim_lane(name, owner)` / `release_lane` mapped to `.tmp/intercom/LANE-*.md`, with read-only discovery of existing lanes; `research_discover(query)` over `.tmp/research` + `.plan` via existing grep/glob (no new index).
- [ ] Main↔subagent request/response carries a correlation id; a subagent cannot spawn further unless the parent allows; subagent↔subagent messaging is default-deny unless the parent explicitly enables it.
- [ ] Main↔ACP fan-out uses the outbound ACP client (one session per profile, cancel support; composition-root gap G1 tracked in the ACP review tickets — fail closed until it lands).
- [ ] Main↔main (other instance) goes through federation `POST /api/peer-work/run`, no new protocol; a global in-flight cap (application-level semaphore; provider-level caps stay in `usage-ledger`).
- [ ] Unit tests: lane claim/release contention, correlation-id routing, deny-default lateral/nested spawn refusal, in-flight cap enforcement. No DB migration, no new service.

## Related Files

- `src/integrations/loop-lore-facade/ops/delegation.ts` (`delegate_task` owner), `.tmp/intercom/LANE-*.md` (lane convention)
- Federation peer-work route (`POST /api/peer-work/run`), `src/autonomy/governor/` (cap policy neighbor)
- `TASK-harness-subagent-delegation`, `TASK-harness-multi-agent-turn-queue`, `TASK-harness-assistant-tool-registry-discovery` (subset rule)

*Sync pending: no git issue yet — register via `giwt ticket` / `bun run plan:sync`.*


git issue: 6480912
