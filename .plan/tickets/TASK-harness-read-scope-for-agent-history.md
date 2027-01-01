<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness read scope for agent-facing history and logs

**Status:** Not Started

**Status Note:** 2026-12-14 — own-run-by-id slice built in worktree harness-lolo-p1p2-1214 (commit c555e762c, tool harness_run_read, scoped id+actor_id+chat_id). Ticket NOT Done: transcript peek and bounded exec-log tail remain (Slice B follow-up assessment in .tmp/intercom/FIXED-lolo-p1p2-followups-1214.md).

**Priority:** Medium

**Effort:** Medium

**Epic:** epic-harness-integration

**Caveats:** TOCTOU: principal may lose access between check and read, security: run logs can carry tool output, authorization: per-thread/chat principal binding, parallelism: n/a, partial failure: omit the section, rollback: revert the registration, stale state: logs are append-only, data races: n/a, idempotency: read-only tool, observability: the read itself is audited like other harness reads

**Summary:**

Define a read scope that lets an agent see its own run history and bounded log tails through the facade/tool registry, instead of requiring host CLI access or an admin HTTP call.

**Context:**

Verified 2026-12-03 (`.tmp/research/harness-secret-injection-scouting-2026-12-03-lolo-only.md:85-89` and §5.4; `.tmp/research/harness-capabilities-pre-promotion-2026-12-03.md` §2.2.5): exec-log/report reads are admin-HTTP only with tail bounds (`MAX_LINES = 20_000`, `READ_WINDOW_BYTES = 4 MiB`), and `bun run logs:query` needs host access — an agent token has no read path. The `harness` memory scope already exists (`src/memory/types.ts:27-37`) but provisioning denies it until a harness-session identifier is threaded in, and facade `memory.*` restricts scopes to character+assistant. The research recommends adding this scope only when agent-facing history reads ship.

**Acceptance Criteria:**

- [ ] Decision note names the exact surfaces an agent may read (own run report, bounded exec-log tail, committed prior-run summaries) and the principal binding for each; reuses the existing `harness` scope, no new scope enum.
- [ ] Any new tool is read-only (`sideEffects: "none"`), role-gated via `src/harness/tool-registry.ts`, bounded by the existing caps, and scoped to the calling principal's thread/chat.
- [ ] An agent token cannot read another principal's run rows or logs (negative test).
- [ ] Unit tests for the scope filter and caps; `bun run check` green.

## Related Files

git issue: 589ce05

- `src/memory/types.ts` (existing `harness` scope)
- `src/harness/tool-registry.ts`, `src/harness/exec-log.ts`, `src/integrations/loop-lore-facade/ops/memory.ts` (`FACADE_MEMORY_SCOPES`)

**Related:** `.tmp/research/harness-secret-injection-scouting-2026-12-03-lolo-only.md` (§3, §5.4), `.tmp/research/harness-capabilities-pre-promotion-2026-12-03.md` (§2.2.5), `epic-harness-integration.md`