<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness frontend consolidation (admin Runs tab)

**Status:** In Progress
**Status Note:** Web + TUI surfaces already shipped: `/api/v1/harness/{runs,runs/:runId,stats}` (`src/routes/harness/index.ts`), admin tab (`src/views/admin.html:72`) + panel + Alpine state, `src/tui/harness/` 7 files wired to F3 (`src/tui/app.ts:75,89-93`), all reading the JSONL via `harness/query.ts`. Remaining: analytics per-model sub-block (needs `TASK-harness-stats-dashboard` telemetry events) and TUI command-registry verbs.
**Priority:** medium
**Effort:** Medium
**Epic:** epic-harness-integration
**Summary:** New "Harness"/"Runs" tab in admin.html reusing the admin shell + existing patterns; TUI gains dispatch verbs as command-registry entries (zero TUI rewrite); harness HTTP reads are an upgrade path only.
**Context:** `src/views/` (22 files, auto-discovered via `plugin-pages.ts` + `serveView`, `adminViewGuard`); admin.html has 13 tabs; `src/routes/admin/` has 15 sub-routes (`admin/index.ts:49-63`); agency `spend.ts` is game currency (reuse the ledger pattern, not the unit); TUI is a thin HTTP client (`tui/app.ts`, chat widget POSTs `/api/chats/:id/messages`); dispatch hook already server-side (`routes/messages/command.ts` dispatchCommand → workflow-routing → runner + session-store 24h TTL).
**Acceptance Criteria:** See ## Acceptance Criteria below.

## Acceptance Criteria

- [x] "Harness"/"Runs" tab in `admin.html` (stat cards, run/approval/budget/trace tables, activity feed) reusing admin shell + `adminViewGuard`; handlers beside existing sub-routes in `admin/index.ts` (follow `audit.ts`/`cron.ts` shape); search/filter reuses `frontend/pages/shared.ts`; in-flight polling reuses `use-request-status.ts`. — Evidenced 2026-12-16 (lane B): tab panel at `src/views/admin.html:167-169` (`harness/admin-harness-panel.html`), Alpine state consuming `/api/v1/harness/runs*` + stats in `src/frontend/alpine/admin-harness.ts:8`, stat cards + run/per-model rows + run filter in `src/frontend/alpine/admin-harness-rows.ts` (`buildStatCards`, `buildRunRows`, `buildModelRows:211`, `filterHarnessRuns`). Note: routes live in `src/routes/harness/` rather than `admin/index.ts`, and the polling/`use-request-status` sub-leg was not separately re-verified; analytics per-model sub-block and TUI verbs remain residual per Status Note.
- [ ] `orchestrate`/`workflowz`/`omp` verbs as new `assistant/commands/registry.ts` entries reusing `confirmAndDispatch` + session-store TTL; prompt assembly via `PromptAssembler` PROMPT_SECTIONS (never hand-rolled strings); `agency/` BDI untouched.
- [ ] Upgrade path (only if CLI proves insufficient): GET `/api/harness/conflicts|issues|prs|diff` reusing the same formatter fns (one format fn, two sinks) — not a second implementation.
- [ ] Related epics cross-linked, not absorbed: `epic-mobile-app.md`, `epic-desktop-app.md`, `epic-headless-alternative-frontends.md`.

## Related Files

- `src/views/admin.html`, `src/routes/admin/`, `src/frontend/pages/shared.ts`, `src/frontend/alpine/use-request-status.ts`
- `src/assistant/commands/registry.ts`, `workflow.ts`, `workflow-runner.ts`, `workflow-session-store.ts`, `src/routes/messages/command.ts`

*Sync pending: no git issue yet — register via `giwt ticket` / `bun run plan:sync`.*


git issue: 4ae6238
