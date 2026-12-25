<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: grouped DB queue counts (measure-first)

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Caveats:** performance, verification owed

**Summary:**

Measure-first ticket: grouped queue counts at the DB layer are proposed, but cost/shape of the current queue-count queries is unmeasured. AC1 measures the current queue-count query cost and shape at realistic scale and records the measurement in this ticket; implementation is gated on that measurement, so no grouped-count rewrite until the numbers land here.

**Context:**

Evidence: .tmp/intercom/FOLLOWUPS-hier-1216.md S2 (grouped DB queue counts, measure-first) citing FOLLOWUPS-intercom-1216.md + FOLLOWUPS-research-1216.md. Count uncapped/atomic posture per interview defaults Q5a recorded in the FOLLOWUPS-hier-1216.md header.

**Acceptance Criteria:**

- [ ] AC1 (measure first): current queue-count query cost/shape measured (query text, row counts scanned, timing at stated scale) and recorded in this ticket
- [ ] Implementation gated on AC1: grouped-count approach chosen from the recorded measurement, or ticket closed as not needed if counts are already cheap
- [ ] Grouped DB queue counts implemented per the AC1-gated approach (single grouped query instead of per-status/per-queue counts)
- [ ] Counts remain uncapped and atomic per the recorded measurement posture
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: 5125a9d
