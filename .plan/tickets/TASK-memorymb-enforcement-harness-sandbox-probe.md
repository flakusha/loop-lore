<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: memoryMb enforcement in harness sandbox (probe-first)

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Caveats:** security, stale state

**Summary:**

The harness sandbox declares a memoryMb limit that is not enforced. This ticket is probe-first: establish what enforcement mechanism is actually available on this platform (for example OS-level rlimit or a worker boundary), record the probe result in this ticket, and only then implement. Gate: fail-closed versus warn-only is decided by the probe outcome and recorded here; it is deliberately not pre-decided in this ticket body.

**Context:**

Evidence (.tmp/intercom/FOLLOWUPS-intercom-1216.md and .tmp/intercom/FOLLOWUPS-research-1216.md S1, E11): enforce sandbox memoryMb (declared, unenforced; Bun has no native knob, probe mechanism, fail-closed vs warn); confirmed by grep at src/assistant/guard/sandbox.ts:20 ponytail note. Related shipped guard notes record memoryMb as declared-only in-process with a real-worker or OS-rlimit upgrade path. Sources: .tmp/intercom/PLAN-index-1214g.md S6/E11, .tmp/intercom/FOLLOWUPS-hier-1216.md S2.

**Acceptance Criteria:**

- [ ] Probe completed on this platform: available memory-enforcement mechanism(s) identified and the result recorded in this ticket (mechanism, limits, evidence)
- [ ] Gate applied: fail-closed vs warn-only decided from the probe outcome and recorded in this ticket before implementation proceeds
- [ ] memoryMb enforced (or warned) per the recorded gate decision, replacing the declared-only behavior where the probe shows enforcement is possible
- [ ] Regression tests cover an over-limit run under the decided mode
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: 63638fb
