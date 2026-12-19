<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: harness stats by profile rollup

**Type:** TASK
**Status:** Not Started
**Priority:** P1
**Effort:** Medium
**Tags:** harness, stats, prometheus, admin
**Caveats:** durable source required, local-instance scoping, process-lifetime counter naming

**Summary:** Add a durable per-profile rollup to `/harness/stats`; the Prometheus `byProfile` signal is a process-lifetime count only today.

**Context:** `/harness/stats` has no per-profile rollup (`src/routes/harness/stats.ts:89-153`), and the Prometheus `byProfile` signal is a process-lifetime count only (`src/harness/exec-log.ts:96-99`, `src/routes/harness/metrics.ts:79-89`).

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] `/harness/stats` includes a per-profile rollup backed by durable run/call rows, not process-lifetime counters.
- [ ] Prometheus `byProfile` either reads the durable rollup or is explicitly documented as process-lifetime; naming and semantics agree.
- [ ] Rollup respects local-instance scoping and existing admin-only auth.
- [ ] Targeted tests cover rollup grouping and removed/zero-profile behavior.

## Evidence

- `src/routes/harness/stats.ts:89-153`

git issue: 347cb9f

- `src/harness/exec-log.ts:96-99`
- `src/routes/harness/metrics.ts:79-89`