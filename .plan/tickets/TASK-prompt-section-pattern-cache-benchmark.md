<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: prompt-section pattern cache — benchmark-first

**Status:** Not Started
**Priority:** low
**Effort:** Medium
**Caveats:** performance, stale state, idempotency

**Summary:**

Benchmark-first shape: measure whether a pattern cache for prompt sections
pays off, record the result, and only then gate any implementation on that
recorded result. No cache is built on speculation.

**Context:**

Source: .tmp/intercom/FOLLOWUPS-hier-1216.md section 8:
"[NEEDS-FILING] Prompt-section pattern cache (benchmark first; PLAN-extend #17) +
branch-merge BFS 2000-node cap revisit (extend #8 second clause) —
I other." Evidence in .tmp/intercom/FOLLOWUPS-intercom-1216.md (PLAN-extend #17)
and .tmp/intercom/PLAN-extend-1214g.md. Interview default Q2a:
verify-first shapes for benchmark-gated work.

**Acceptance Criteria:**

- [ ] AC1 (benchmark): prompt-section pattern matching/assembly benchmarked
  on representative real workloads (named corpus, named command); numbers
  recorded in this ticket — wall time, call counts, cache-hit potential

git issue: 52bdc7b

- [ ] Decision recorded from the numbers: cache justified (expected hit rate
  and saving worth the invalidation cost) or not justified (close with the
  benchmark as the evidence)
- [ ] Implementation is gated on the recorded AC1 result: if it proceeds, the
  cache design names its invalidation rule and memory bound up front; if it
  does not, no cache code lands
- [ ] Benchmark is re-runnable from the recorded command (no one-off numbers)
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated