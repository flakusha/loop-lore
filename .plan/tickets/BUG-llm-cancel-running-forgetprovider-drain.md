<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: LLM cancel-running does not stop req.run() + forgetProvider drain guard (FU-4/FU-5)

**Status:** Done
**Priority:** high
**Effort:** Medium
**Caveats:** TOCTOU, parallelism, idempotency, lock/unlock lifecycle, observability

**Summary:**

Grouped LLM lifecycle pair. FU-4: cancel of a running request does not stop
`req.run()` — the underlying run continues after cancel is accepted. FU-5:
`forgetProvider` lacks a drain guard — a provider can be forgotten/dropped
while calls are still in flight against it.

**Context:**

Source: .tmp/intercom/FOLLOWUPS-hier-1216.md section 8:
"[NEEDS-FILING] LLM FU-4 cancel-running + FU-5 forgetProvider drain —
R section 5." Evidence in .tmp/intercom/FOLLOWUPS-research-1216.md
section 5 (remaining-followups LLM batch). Distinct from the R section 1
`ast-grep` FU-4/FU-5 harness legs (reap/abandoned-catch) — same labels,
different subsystem; this ticket is the LLM provider leg only.

**Acceptance Criteria:**

- [ ] FU-4 leg: cancelling a running request stops `req.run()` (abort signal
  honored by the run, terminal state recorded); regression test proves no

git issue: dea4dcb

  further provider work lands after cancel resolves
- [ ] FU-4 leg: cancel is idempotent — double-cancel and cancel-after-complete
  behave sanely (no throw, no state corruption), covered by test
- [ ] FU-5 leg: `forgetProvider` drains or refuses while calls are in flight
  (in-flight calls complete on the old provider or fail with a named error,
  never silently); regression test for forget-during-call
- [ ] FU-5 leg: after drain, the provider is actually gone (no leaked
  registry entry), covered by test
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


## Resolution

Implemented in worktree `next-wave-1219d`.

- `src/llm/resource-manager-types.ts:33` — `ScheduledRequest.run(signal: AbortSignal)` forwards abort signal to provider work.
- `src/llm/internal-handle.ts:16,59,90-101` — handle owns `AbortController`; `cancel()` rejects with scheduler error and aborts with same Error (idempotent via state guard).
- `src/llm/running-handles.ts:42-59` — `untrack` resolves drain waiters when tracked set empties; `drain(provider)` waits for no tracked handles.
- `src/llm/resource-manager.ts:93-100` — `submit()` refuses a provider marked `forgetting`; `:140-165` — `forgetProvider` cancels queued + dispatched handles, drains real runs, then deletes queues/limiters and drops tracking.
- `src/llm/resource-manager.ts:273-324` — `runOne` combines handle signal with `AbortSignal.timeout` (`:283-284`), passes signal into `req.run` (`:300`), releases limiter/timer after race, then awaits real `providerRun` before untrack (`:311-324`).
- `src/generation/scheduler.ts:96-103` and `src/aux-pipeline/runner.ts:204-212` — production call sites combine/forward the scheduler signal into provider requests.
- Tests: `src/llm/internal-handle.test.ts:97`, `src/llm/resource-manager.test.ts:526`, `:557`, `:595`, `src/generation/scheduler.test.ts:146`, `src/aux-pipeline/aux-pipeline.test.ts:227`.

Verification: `bun test --isolate src/llm/resource-manager.test.ts src/llm/internal-handle.test.ts src/generation/scheduler.test.ts src/aux-pipeline/aux-pipeline.test.ts` → 60 pass / 0 fail; `bunx eslint` 0 errors on touched files (1 pre-existing warning in `internal-handle.ts:66`); `bunx dprint check` exit 0.

Residuals:
- `forgetProvider` drain waits for the real `req.run(signal)` promise, so a never-settling run keeps it pending indefinitely (a bounded drain deadline would change the forget contract; operator decision) — `src/llm/resource-manager.ts:157-158,320-324`.
- Limiter slot release is intentionally decoupled from provider-run settlement so timeout/cancel free the slot while tracked running state and drain wait for `providerRun` — `src/llm/resource-manager.ts:311-317`.