<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Docs spec index harness image edit blender agent

**Status:** In Progress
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

**Context:**

Several shipped areas (`src/harness/`, `src/image-edit/`, `src/blender/`, and the agent/autonomy/aux-pipeline code) had no source-pointed spec index pages, while `plugin-system.md` and `integrations-architecture.md` lagged behind migration-017 origin-scoping and the MCP stdio server. The group-chat spec is tracked separately and deliberately not duplicated here.

**Acceptance Criteria:**

- [x] Short index spec pages added for `src/harness/`, `src/image-edit/`, `src/blender/`, `src/agent|autonomy|aux-pipeline/` (shipped-vs-open, source-pointed). Pages: `docs/spec/harness.md`, `docs/spec/image-edit.md`, `docs/spec/blender.md`, `docs/spec/agent-autonomy-aux.md` (one combined page for agent/autonomy/aux; sections kept separate — autonomy is world pacing, not the agent API).
- [x] `plugin-system.md` refreshed for migration-017 origin-scoping.
- [x] `integrations-architecture.md` refreshed for the MCP stdio server.

**Worktree note (2026-12-16):** Implemented in worktree `docs-spec-index-1216` (not finalized; landing SHA recorded in lane handoff to Main). Verified: `bun run docs:paths` OK (1330 tokens), markdownlint 0 issues on all changed files.

git issue: 35377de
