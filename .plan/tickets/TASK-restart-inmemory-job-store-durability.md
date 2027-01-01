<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: In-memory job store durability decision (video / matting / builder / export-sse)

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-state-folder-db-maintenance
**Tags:** restart-recovery, durability, state-dir, reliability

**Summary:** Decide per in-memory job store whether crash-loss is acceptable, and implement the cheapest hardening for each: persist, drain on shutdown, or document the post-restart contract.

**Context:** Four job stores are pure in-memory `Map`s with no persistence hooks and no shutdown handler, so all state is lost on restart (ground-truth section 9):

| Store | Shape | TTL / cap | Client view after restart |
|---|---|---|---|
| `src/generation/video-jobs.ts:68` | `Map`, cap 500 | no TTL | job id gone; status route misses |
| `src/generation/matting/job-store.ts:12` | `Map` + `pruneJobs` | 30 min TTL + cap | 404, read as done via asset `alpha_status` fallback (`:23`) |
| `src/generation/builder/run-job-store.ts:29` | `Map`, `RUN_TTL_MS = 30min`, `pruneRunJobs` | no persistence | post-TTL polls read 404 (`:40`) |
| `src/routes/export-sse/jobs.ts:22` | `Map` | none found | status route returns 404 (`status.ts:27`) |

Matting already has a durable fallback (asset `alpha_status`); the rest degrade to miss/404. The question per store is: persist rows to the DB (new table needs migration 019 — highest today is `018_harness_runs_calls`), drain on graceful shutdown, or explicitly accept and document loss.

**Acceptance Criteria:**

- [ ] Decision recorded in this ticket per store: persist / shutdown-drain / accept-and-document, with one-line rationale each.
- [ ] Cheapest hardening implemented for all four stores per the decision (e.g. shutdown-hook drain where graceful shutdown can be relied on, documented 404-means-unknown contract + boot log line where loss is accepted, matting-style durable fallback where a residue column already exists).
- [ ] If any store decides "persist", file the follow-up build ticket (schema + migration 019 + rehydrate) rather than growing this ticket.
- [ ] Docs updated where the contract is user-visible (status-route 404 semantics: "unknown, not failed" vs "done").

git issue: 0277314


**Related:**

- `src/generation/video-jobs.ts`
- `src/generation/matting/job-store.ts`
- `src/generation/builder/run-job-store.ts`
- `src/routes/export-sse/jobs.ts`
- `src/server/shutdown.ts`
- `TASK-restart-video-deferred-boot-pump.md`
- `epic-state-folder-db-maintenance.md`
- `epic-runtime-integrity-fail-safes.md`

**Caveats:** Shutdown hooks do not run on SIGKILL or host power loss — drain-on-shutdown is best-effort only, never the sole durability story for anything billing-adjacent. New tables need migration-slot coordination (next is 019) and Kysely/schema regen. Do not weaken the export-sse 404-over-403 behavior (`status.ts:27` deliberately returns 404 so a mismatched caller cannot distinguish) — durability work must preserve that property.
