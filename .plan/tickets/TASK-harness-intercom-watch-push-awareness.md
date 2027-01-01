<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Intercom watch push-awareness spike

**Status:** Not Started

**Priority:** Medium

**Effort:** Research (spike)

**Epic:** epic-harness-integration

**Caveats:** TOCTOU: lane state may change between event and read, security: intercom files can carry sensitive lane notes, authorization: project-keyed store only, parallelism: multiple watchers per project, partial failure: fall back to polling, rollback: research-only (no code), stale state: events are append-only, data races: n/a, idempotency: event replay must be safe, observability: watcher errors surface in the event log

**Summary:**

Research/spike for a push-style `intercom watch` that notifies agents of new lane claims/FIXED events instead of polling hundreds of hand-written intercom files. Decide the watcher primitive, scope, and backpressure before any giwt change.

**Context:**

Verified 2026-12-03 (`/home/flak/git-ai/giwt/.tmp/research/next-tooling-areas.md:32-47` and `:58-63`): giwt `src/intercom/` ships claim/done/ls/read/gc with O_EXCL claims and O_APPEND events, but no `watch` command exists in giwt `src/commands/`. The research signals (artifact-exclusive communication, file-based one-to-many channels) favor a push channel; `TASK-harness-intercom-board-source-of-truth.md` owns which subset is authoritative, not delivery. The tracking addendum counts 568 LANE and 652 FIXED files, most hand-written scratch — the polling cost is measured, not speculative.

**Acceptance Criteria:**

- [ ] Dated research note comparing a filesystem watcher against tailing the existing event log, with project scoping, backpressure, and event-replay safety spelled out.
- [ ] Explicit ship/defer verdict with a one-line change estimate and the named follow-up ticket if ship.
- [ ] States that this does not change the board source-of-truth decision.
- [ ] No code, dependency, or config changes in the giwt or loop-lore repos.

## Related Files

git issue: 81ec7da

- `node_modules/giwt/src/intercom/` (claim/done/ls/read/gc primitives)
- `node_modules/giwt/src/commands/` (where a watch command would register)

**Related:** `/home/flak/git-ai/giwt/.tmp/research/next-tooling-areas.md` (§3, recommendation), `TASK-harness-intercom-board-source-of-truth.md`, `epic-harness-integration.md`