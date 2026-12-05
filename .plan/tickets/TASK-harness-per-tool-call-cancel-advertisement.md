<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Per-tool-call cancellation advertisement spike

**Status:** Not Started

**Priority:** Low

**Effort:** Research (spike)

**Epic:** epic-harness-integration

**Caveats:** TOCTOU: child may finish before cancel lands, security: cancel must not bypass the permission gate, authorization: same role gate as the tool, parallelism: one cancel per in-flight call, partial failure: leave the call terminal on failed cancel, rollback: research-only (no code), stale state: n/a, data races: cancel vs completion race is the core case, idempotency: repeated cancel is a no-op, observability: cancel reason already rides `error_message`

**Summary:**

Research/spike: decide whether harness tools should advertise per-tool-call cancellation (ACP v1/v2) alongside the session-level `session/cancel` already wired, and how a cancel would reach a running child or JSON-RPC request.

**Context:**

Verified 2026-12-03 (`.tmp/research/harness-call-queue-timeouts-cancel-2026-12-03-lolo-only.md:90-95` and `:108-116`): the adapter sends `session/cancel` and answers parked permission asks (`src/integrations/harness/generic-acp.ts:461-473`), but per-tool-call cancel capability is not surfaced. The plugin executor races every tool call at 30 s (`packages/plugins/src/plugins/tool-executor.ts:41`) and `runExternal` kills the child on its 20 s timeout (`src/harness/external-tools.ts:128-133`) — neither has a caller-driven cancel path. ACP v2 is already tracked separately; this spike is the tool-level seam, not the protocol ticket.

**Acceptance Criteria:**

- [ ] Dated research note mapping which tools would get a cancel capability, how cancel propagates to `Bun.spawn` children and JSON-RPC requests, and what stays session-only.
- [ ] Explicit ship/defer verdict with a one-line change estimate; if defer, name the trigger (first long-running model-visible tool).
- [ ] States that session-level cancel and the ACP v2 ticket remain the current contract.
- [ ] No code, dependency, or config changes.

## Related Files

git issue: eef96b3

- `src/integrations/harness/generic-acp.ts` (`cancel`)
- `packages/plugins/src/plugins/tool-executor.ts`, `src/harness/external-tools.ts`, `src/integrations/harness/queue.ts` (`cancel`)

**Related:** `.tmp/research/harness-call-queue-timeouts-cancel-2026-12-03-lolo-only.md` (§6–7), `epic-harness-integration.md`