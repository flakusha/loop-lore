<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Admin LLM execution analytics — per-model/per-provider tokens, latency, cost rollups

**Status:** In Progress
**Priority:** high
**Effort:** Medium
**Epic:** epic-analytics-observability
**Summary:** Add one admin-only rollup endpoint over `telemetry_events` grouped by model x provider, so admins get fleet-wide LLM spend/latency/error analysis.
**Context:** Found 2026-09-27 during LLM execution-stats analysis. Per-user analytics exist; the admin fleet-wide cut does not. Depends on the canonical usage envelope and shared pricing registry so token, cost, and completeness fields are trustworthy.
**Acceptance Criteria:** See ## Acceptance Criteria below.
**Related:** BUG-repair-telemetry-analytics-ui-contracts, TASK-cache-token-propagation-into-execusage-exec-log-and-aux-call, TASK-per-model-per-provider-cost-attribution-for-llm-execution-st, FEAT-GENERATION-USAGE-ANALYTICS, BUG-generation-completed-latencyms-hardcoded-to-0-on-two-emit-pa, FEAT-admin-analytics-latency-p50-p95-p99-trends-sse-live-push-cha, src/routes/telemetry.ts, src/routes/analytics.ts, src/routes/admin/aux-telemetry.ts

## Summary

Admins have per-user conversation analytics (`GET /api/analytics/overview` — user-scoped) and AUX-pipeline rollups (`GET /api/admin/telemetry/aux` — aux calls only), but no fleet-wide view of primary LLM execution: tokens, latency, errors, and cost grouped by model x provider across all users. `GET /api/telemetry/analytics/models` (telemetry.ts:105-135) groups by `event_type` only — it answers "how many completions" but not "which model burned what". This ticket adds the missing rollup; E10 percentiles and Chart.js widgets consume it later.

## What

- Existing cuts: `telemetry.ts:77` summary (total count), `:105` models (count by event_type), `:136` errors (grouped counts), `:171` daily (counts by day) — all counts, no token/latency/cost dimensions.
- Data available: `generation.completed` carries prompt/completion/totalTokens + latencyMs + model + provider (post-store.ts:147, non-stream.ts:170, stream-to-client.ts:233); `aux.call` carries the same via aux-telemetry.ts.
- Pattern to copy: `src/routes/admin/aux-telemetry.ts` — server-source-only, HMAC PII posture, `MAX_LIMIT` cap, `since` window clamp, `aggregate_only` mode, `admin.system` gate.
- Frontend: `src/frontend/alpine/admin-analytics.ts` and `src/components/admin/analytics-panel.html` already render summary/daily/errors/conversation-overview — new widget plugs into the same tab, no new page.

## Why

"Which model costs us most / fails most / is slowest" is the first question every admin asks and no endpoint answers. One rollup endpoint unblocks the E10 chart widgets and the cost-governance UI without touching the event pipeline.

## Scope

- New `GET /api/telemetry/analytics/llm-usage` (naming per implementer): `source = 'server'`, `admin.system` gate, bounded `since` window, grouped by `(model, provider)` with calls/successes/failures, prompt/completion/total/cache tokens, average latency, observed/estimated/missing cost, and `costCoverage`.
- `aggregate_only`-style default: rollup rows only, no per-event PII; follow aux-telemetry.ts redaction posture (no `event_data`/`user_id`/`chat_id` on the wire).
- Admin-system.ts widget: one table/cards block rendering the rollup (no Chart.js — E10 owns charts).
- Tests: seeded fixture asserts per-model grouping, window clamp, non-admin rejection, no PII on the wire.
- Out of scope: percentiles (E10), SSE live push (E10), alerting (E11), pricing table (sibling TASK), latency source fix (sibling BUG — rollup reads whatever is stored).

## Acceptance Criteria

- [x] `GET /api/telemetry/analytics/llm-usage` returns per-model x provider rollups, admin-only, server-source-only
- [x] Window clamps + response cap match aux-telemetry posture; no PII on the wire
- [x] Admin analytics tab renders the rollup without polling regressions
- [x] Non-admin requests rejected (401/403); `bun test src/routes/telemetry.test.ts` green
- [x] Token totals include cache classes only when reported; missing usage is not counted as zero.
- [ ] Cost response separates observed/estimated/missing values and exposes aggregate coverage.
- [ ] Daily series uses timezone-aware buckets and includes empty days inside the bounded window.

## Status Notes

Implementation: the rollup lives in `src/routes/telemetry-llm-usage.ts` (Elysia plugin, mounted from `telemetryRoutes` in `src/routes/telemetry.ts` right next to the other `/analytics/*` cuts — kept in a sibling file because `telemetry.ts` already sits near the size-strict line budget) and copies the `aux-telemetry.ts` posture verbatim: `admin.system` gate, default-24h `since` clamped to a maximum 7d window (invalid or over-wide `since` → 400), scan cap + 100-group response cap, aggregate-only rows with no `event_data`/`user_id`/`chat_id`/`session_id` on the wire. Rows group by (model, provider) — missing model/provider fold to `"unknown"` — and carry calls/successes/failures, prompt/completion/total/cached-input/cache-creation token sums, average latency, plus `tokenEvents`/`latencyEvents` counters so sums only cover events that actually reported the metric (missing usage is never counted as zero).

Widget: one table block (model/provider/calls/ok/failed/prompt/completion/avg ms/cost) in the analytics tab of `src/components/admin/analytics-panel.html`, fed by `analyticsLlmUsage` in `src/frontend/alpine/admin-analytics.ts` (fetched alongside the other cuts in the existing `Promise.allSettled`, optional like the per-model cut — a failed or malformed response leaves the widget empty and never toasts). No Chart.js.

Unticked ACs and why:
- Cost split — the canonical usage envelope / pricing registry is the sibling TASK-per-model-per-provider-cost-attribution ticket (unlanded; it also needs a migration, out of this lane's constraints). Every row carries `costStatus: "missing"` so the wire shape is ready.
- Timezone-aware daily series with empty-day fill — a separate series surface beyond this ticket's rollup row shape; deferred to keep the diff small (no consumer yet until E10 charts land).

Tests: `src/routes/telemetry.test.ts` — grouping/token/latency sums, missing-usage semantics, 8d-old event exclusion, invalid + over-wide `since` 400s, non-admin 403, aggregate-only wire (asserted absence of PII fields).
