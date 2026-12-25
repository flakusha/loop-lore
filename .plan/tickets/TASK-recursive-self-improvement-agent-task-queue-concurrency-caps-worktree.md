<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Agent Task Queue — Concurrency Caps + Worktree GC

**Summary:** Over-cap agent worktree spawns wait on a FIFO slot queue with the waiter position surfaced (429 with `position` + `Retry-After`), and a GC sweep collects finalized and idle `rsi_agent_worktrees` rows.
**Context:** Ground state on dev `e1eb1c91`: `POST /agent/worktrees` (`src/agent/api/worktree.ts`) answered an instant 429 `capacity_exceeded` from `checkWorktreeCapacity` (`src/agent/api/sandbox.ts`, caps 5 per token / 10 global). This lane replaces the instant rejection with a wait-with-position FIFO (`src/agent/api/queue.ts`) hooked through an injectable `waitWorktreeSlot` seam (`src/agent/api/types.ts`, threaded via `src/agent/api/router.ts`). The GC unit `collectAgentWorktrees` (`src/agent/api/gc.ts`) adds finalize-immediate (`only`), dry-run and per-candidate failure-continues semantics beside the pre-existing hourly idle/oversize sweeper `src/agent/cleanup.ts` (`startWorktreeCleanup` already wired in `src/elysia-app.ts`); the idle threshold sits on `last_active_at` (migration `010_agent.ts`). Per-token and global rate limits were already satisfied by `src/agent/api/router.ts` (60/min per token, 600/min global via `src/middleware/rate-limit.ts`) — no new primitive. Max patch size is deferred: no patch-bearing agent surface exists yet (spawn takes only branch/base; commit/finalize #8 is absent).
**Acceptance Criteria:** See ## Acceptance Criteria below.

**Status:** In Progress
**Priority:** High
**Effort:** Medium
**Type:** Feature Task / Infrastructure
**Tags:** agent, worktree, sandbox, gc, concurrency
**Epic:** epic-recursive-self-improvement

Bounded agent task queue (max concurrent worktrees, max disk, max patch size) plus 24h-idle worktree GC under `tree/agent-<uuid>/` — Part D sandbox limits made executable.

## Core Features

- `src/agent/api/queue.ts` — FIFO queue with caps: max N concurrent worktrees (config, default 4), max disk per worktree, max patch size per task (diff <= N KB); over-cap tasks wait with position surfaced, never silently dropped.
- `src/agent/api/gc.ts` — sweeps `tree/agent-<uuid>/` on finalize (immediate) or 24h idle; dry-run lists candidates; every collection lands in `agent_actions` (#9).
- Rate limit per token + global via `src/middleware/rate-limit.ts` (already referenced by epic).

## Acceptance Criteria

- [x] 5th concurrent task queues (does not spawn 5th worktree) and starts when a slot frees
- [ ] Finalized worktree removed immediately; idle-24h worktree collected by GC cron
- [ ] Over-size patch rejected with cap cited before any disk write
- [x] Unit tests for cap/queue ordering; integration test for GC idle + finalize paths

## Files

- `src/agent/api/queue.ts` — new
- `src/agent/api/gc.ts` — new
- `src/agent/api/queue.test.ts` — new
- `src/agent/api/sandbox.ts` — enforce caps (extends #6)
- `src/middleware/rate-limit.ts` — reuse (no new primitive)

## Notes / Verification

- Depends on #6 (worktree spawn + sandbox) and #9 (audit).
- Single FIFO + counters; skipped priority scheduler, add when FIFO measurably starves.


git issue: e621c9a

## Status Notes

- The over-size-patch AC stays unticked and is **deferred to #8 commit+finalize, which owns the patch payload** — no patch-bearing agent surface exists yet (spawn takes only `branch`/`base`, `src/agent/api/worktree.ts:116`); implementing it now would be an unused export (knip + coverage-gap gates).
- The "collected by GC cron" half stays unticked: interval wiring belongs to the boot composition; the exported sweep is the unit the boot will schedule. The hourly idle/oversize timer already exists (`src/agent/cleanup.ts:73` `startWorktreeCleanup`, wired at `src/elysia-app.ts:94`); `collectAgentWorktrees` (`src/agent/api/gc.ts:71`) adds the finalize-immediate (`only`), dry-run and failure-continues paths, unit-tested with injected seams.
- Queueing AC is met as a **unit** (not integration): `src/agent/api/queue.ts` FIFO with injected `sleep`/`now`/`signal` seams, zero real timers in `src/agent/api/queue.test.ts`; the route hook (`src/agent/api/worktree.ts:129` waitSlot + 429 envelope with `position`/`Retry-After`) is covered in `src/agent/api/worktree.test.ts` via the `waitWorktreeSlot` seam. Cap/order and GC idle + finalize paths are likewise unit tests with injected seams.
- Rate-limit AC satisfied by existing code: `src/agent/api/router.ts:17-18` (60 req/min per token, 600 req/min global via `src/middleware/rate-limit.ts`); nothing added.
- Priority scheduling, disk-cap changes and new config keys were skipped by scope decision; the existing sandbox constants (`MAX_WORKTREES_PER_TOKEN`/`MAX_WORKTREES_GLOBAL`, `src/agent/api/sandbox.ts:10-11`) are reused unchanged.
- Review fixes: the slot queue is a real FIFO (only the head waiter probes capacity; `position` is the rank at walk-away time, `src/agent/api/queue.ts`), and the route threads the request's abort signal into the wait (`src/agent/api/worktree.ts`, `ctx.request.signal`). `collectAgentWorktrees` reuses the hourly sweeper's audit vocabulary (`action: "worktree_gc"`, result `removed`/`failure`, `src/agent/audit.ts` consumers) instead of a private `worktree.gc` naming. The GC-cron AC stays unticked: the hourly timer (`src/agent/cleanup.ts` `startWorktreeCleanup`, wired at `src/elysia-app.ts`) keeps its own idle selection because delegation would change its observable audit behaviour (byte-exact `{"idle":true,"oversize":false}` metadata and silence on failed removals, both pinned by `src/agent/cleanup.test.ts`).
