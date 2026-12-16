<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Docs spec index harness image edit blender agent

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-docs-reconciliation
**Tags:** docs
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Promoted from REVIEW-ticket-gaps-1216.md (proposed filing 4, P2, M).

Problem/Evidence:

- No short index spec pages exist for `src/harness/`, `src/image-edit/`, `src/blender/`, or `src/agent|autonomy|aux-pipeline/` (shipped-vs-open, source-pointed).
- `plugin-system.md` / `integrations-architecture.md` are stale on migration-017 origin-scoping and the MCP stdio server.
- Group-chat spec is already tracked separately; do not duplicate it here.

**Acceptance Criteria:**

- [ ] Short index spec pages added for `src/harness/`, `src/image-edit/`, `src/blender/`, `src/agent|autonomy|aux-pipeline/` (shipped-vs-open, source-pointed).
- [ ] `plugin-system.md` refreshed for migration-017 origin-scoping.
- [ ] `integrations-architecture.md` refreshed for the MCP stdio server.

git issue: 35377de
