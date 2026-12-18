<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness peer mailbox over ACP fanout

**Status:** Not Started

**Priority:** High

**Effort:** Large

**Epic:** epic-harness-integration

**Depends on:** `TASK-harness-read-scope-for-agent-history`, principal-aware tool scope (`epic-harness-rsi-repo-access`)

**Caveats:** TOCTOU: presence/roster may change between send and delivery — delivery is best-effort with a recorded verdict; security: mailbox messages are untrusted prompt input to the receiving turn, sanitize like tool output; authorization: who may peek whose mailbox is the read-scope ticket's decision, not this one; partial failure: undeliverable messages land in the recipient's durable inbox, never dropped silently; stale state: inbox rows expire with their thread.

**Summary:**

Add the missing coordination substrate omp provides via `agent://`: a peer mailbox + roster over the existing ACP fanout send, so harness agents (and future lolo-driven dev lanes) can message, peek, and notice each other cross-session.

**Context:**

Audit `.tmp/research/harness-omp-to-lolo-migration-2026-12-12.md` §1/§2.1/§3.5: `src/integrations/harness/acp-fanout.ts:createAcpFanout:96` sends to ACP peers, but there is no cross-session inbox, presence, or transcript-read API for agents — identified there as the single biggest dev-migration blocker for multi-lane work. The read/peek half is already ticketed separately as `TASK-harness-read-scope-for-agent-history` (Not Started); this ticket owns only the mailbox/send/presence half and must land after its design note.

**Acceptance Criteria:**

- [ ] Design note first: roster/presence source, inbox persistence, delivery verdicts, expiry — reuses thread-principal binding, no second identity model.
- [ ] Send path reuses `createAcpFanout`; durable inbox per recipient thread when no live session exists.
- [ ] Peek/read of mailbox contents goes through the `TASK-harness-read-scope-for-agent-history` scope, not a parallel read surface.

git issue: bef0a6f

- [ ] Negative tests: cross-principal send/peek refused; oversized payload refused. `bun run check` green.

## Related Files

- `src/integrations/harness/acp-fanout.ts:96` (`createAcpFanout`)
- `src/integrations/harness/queue.ts` (cancel-only surface today)

**Related:** `TASK-harness-read-scope-for-agent-history.md`, `.tmp/research/harness-omp-to-lolo-migration-2026-12-12.md` (§3.5)
