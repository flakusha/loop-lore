<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: own-run history list/search (actor+chat scoped, cursor-paginated)

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Caveats:** authorization, security, observability

**Summary:**

Extend the shipped by-id own-run read (harness_run_read) with a scoped list/search: actor+chat scoped SQL list, cursor/limit paginated, same bounded/capped fields as the by-id read, no cross-user read. Decision settled: PLAN-index-1214g S6 E1.

**Context:**

Evidence: src/integrations/harness/run-history-tools.ts exposes only harness_run_read by id via getOwnHarnessRun (run-log-db.ts). Per-tool calls visibility and transcript/exec-log peeks remain separate residuals on TASK-harness-read-scope-for-agent-history and are not this ticket. Sources: .tmp/intercom/PLAN-index-1214g.md S6 E1, .tmp/intercom/FOLLOWUPS-intercom-1216.md, .tmp/intercom/FOLLOWUPS-research-1216.md S1.

**Acceptance Criteria:**

- [ ] Scoped list endpoint/tool with cursor pagination and bounded fields
- [ ] Cross-user and cross-chat negative tests (mirrors by-id ACs)
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: 95433b1
