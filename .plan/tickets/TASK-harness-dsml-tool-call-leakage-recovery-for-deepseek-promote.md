<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Harness: DSML tool-call leakage recovery for DeepSeek (promote recovered blocks)

**Status:** Not Started
**Priority:** Medium
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

DeepSeek V4 emits DSML tool-call markup (4 wire variants) that leaks into content/reasoning_content as plain text (silent no-op). omp currently strips+ nags but never promotes well-formed recovered blocks to tool_calls. Implement opt-in recover->rewrite finish_reason->tool_calls path (pi-tool-repair style): stream-aware buffering, string=-aware arg building, code-fence guard, 4 wire variants + U+FF5C/ASCII-pipe transcoding, DOTALL parameter matching. Applies to deepseek class models including v4.1-flash via class fallback. Research: .tmp/research/harness-toolcall-improvement-review-2026-12-03.md + ~/tmp/dsml-leakage-report.md.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated
