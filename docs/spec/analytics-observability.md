<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# Analytics & Observability Routes

Status: Shipped route surface and shipped admin comparisons/leaderboard panel; open feature items are tracked below.

This spec covers the conversation analytics and model-comparison route
handlers and their `/api/v1` mounts. Telemetry storage, structured logging,
and broader observability notes live in `observability.md`.

## Shipped

### Conversation analytics (FEA-2026-056; `analyticsRoutes`)

- `src/routes/analytics/index.ts` exports `analyticsRoutes({ database }, prefix = "/api")`,
  which mounts:
  - `GET ${prefix}/analytics/chats/:chatId` → `chatDetailHandler` (`src/routes/analytics/chats.ts`)
  - `GET ${prefix}/analytics/overview` → `overviewHandler` (`src/routes/analytics/overview.ts`)
  - `GET ${prefix}/analytics/characters` → `charactersHandler` (`src/routes/analytics/characters.ts`)
  - `GET ${prefix}/analytics/quality` → `qualityHandler` (`src/routes/analytics/quality.ts`)
  - `GET ${prefix}/memory/knowledge-graph` → `knowledgeGraphHandler` (`src/routes/analytics/knowledge-graph.ts`)
- `src/routes/v1/content-surface.ts` sets `prefix = "/api/v1"` and mounts
  `analyticsRoutes({ database }, prefix)`; the public paths are therefore
  `/api/v1/analytics/chats/:chatId`, `/api/v1/analytics/overview`,
  `/api/v1/analytics/characters`, `/api/v1/analytics/quality`, and
  `/api/v1/memory/knowledge-graph`.
- `chatDetailHandler` (`src/routes/analytics/chats.ts`) requires an
  authenticated user, checks chat access with `checkChatAccess` (404 when
  inaccessible), accepts optional `from`/`to` query bounds, and returns message
  counts by role, total tokens, average message length, active time span,
  generation count/average latency, cost estimate, and the applied range.
  Telemetry lookups hash chat and user IDs with `hashId`.
- `overviewHandler` (`src/routes/analytics/overview.ts`) requires an
  authenticated user and aggregates only the caller's chats (`chats.created_by`).
  It returns message/token totals, token totals by role, top chats, average
  session length, generation totals, average latency, five latency buckets
  (`<500ms`, `500-1000ms`, `1000-2000ms`, `2000-5000ms`, `>5000ms`), failed
  generation count, and a `$0.002 per 1K tokens` cost estimate.
- `charactersHandler` (`src/routes/analytics/characters.ts`) requires an
  authenticated user and joins assistant messages to chats and character actors
  owned by the caller, groups by actor, orders by total tokens descending, caps
  at 50 rows, and returns message/token totals with average response length and
  tokens per message.
- `qualityHandler` (`src/routes/analytics/quality.ts`) returns aggregate
  generation-quality metrics from assistant-message metadata with ownership
  filtering and optional `model`, `chatId`, `from`, and `to` filters.
- Route behavior is tested by `src/routes/analytics.test.ts`.

### Model comparisons (FEA-2026-057)

- `src/routes/model-comparisons.ts` exports
  `modelComparisonsRoutes({ database }, prefix = "/api")`:
  - `GET ${prefix}/comparisons` lists the caller's `model_comparison_runs`,
    ordered newest first, with `limit` (default 20, clamped 1–100) and `offset`
    (default 0), returning `{ comparisons, limit, offset }`.
  - `POST ${prefix}/comparisons/:id/rating` validates a 1–5 rating and optional
    notes string, checks ownership, stores `ratings.overall`, and returns
    `{ id, ratings }` (404 when the run is not the caller's).
- `src/routes/model-comparisons-analytics.ts` exports
  `modelComparisonsAnalyticsRoutes({ database }, prefix = "/api")`:
  - `POST ${prefix}/analytics/comparisons` validates `messageId`,
    `referenceModel`, `preference` (`better` | `worse` | `same`), and
    `confidence` (0–1), checks that the message belongs to the caller's chat,
    inserts a `model_comparisons` row, and returns 201 with the created row.
  - `GET ${prefix}/analytics/comparisons/leaderboard` aggregates the caller's
    rows by `reference_model`, returning `totalComparisons`, `betterCount`,
    `worseCount`, `sameCount`, and nullable `avgConfidence` rounded to two
    decimals, ordered by total comparisons descending.
  - `GET ${prefix}/analytics/comparisons` returns the caller's rows newest
    first with `limit` default 50 (clamped 1–200).
- `src/routes/v1/content-surface.ts` imports and mounts both plugins with
  `prefix = "/api/v1"`: `modelComparisonsRoutes` and
  `modelComparisonsAnalyticsRoutes`. Public paths are `/api/v1/comparisons`,
  `/api/v1/comparisons/:id/rating`, `/api/v1/analytics/comparisons`, and
  `/api/v1/analytics/comparisons/leaderboard`.
- Comparison route tests live in `src/routes/model-comparisons.test.ts`.

### Admin comparisons panel

- The admin Analytics tab renders a static, escape-safe model-comparisons
  panel from `src/frontend/alpine/admin-analytics-comparisons.ts`:
  `renderComparisonsAnalyticsPanel` (:40) and `comparisonsAnalyticsMarkup`
  (:150) build the leaderboard and comparisons tables with HTML escaping on
  every cell; `adminAnalyticsComparisons.loadComparisons` (:98) fetches both
  cuts with `Promise.allSettled` and clears stale rows when a request fails.
  Full server-bounded rows (the complete leaderboard plus up to 200
  comparisons) are available after 1230g G1 (`8a9574f6a`); backend bounds
  live at `src/routes/model-comparisons-analytics.ts:118-166`.
- The panel is mounted via `x-html="comparisonsAnalyticsMarkup()"` in
  `src/views/admin.html:162` and `adminAnalyticsComparisons` is imported in
  `src/frontend/alpine/admin.ts:8`. Behavior is pinned by
  `src/frontend/alpine/admin-analytics-comparisons.test.ts`.
- Panel labels and empty/error messages are localized through
  `admin.analyticsPanel.*` keys via `t()` from `src/frontend/alpine/i18n.ts`.
  SSE live push, Chart.js widgets, and p50/p95/p99 percentiles remain open as
  noted below.

### Stale citation reconciliation

Older tickets and `epic-analytics-observability.md` describe analytics as a
single route file and cite old line numbers in `src/routes/model-comparisons.ts`.
The current layout is the `src/routes/analytics/` barrel plus handler modules,
with run/rating comparisons in `src/routes/model-comparisons.ts` and preference
analytics in `src/routes/model-comparisons-analytics.ts`. The tests above are
the current route references.

## Open

- Memory visualizer knowledge graph over `asset_links` — FEA-2026-058 /
  gap-audit E14, tracked by
  `FEAT-memory-visualizer-knowledge-graph-over-asset-links`. The
  `GET /api/v1/memory/knowledge-graph` route handler is mounted, while the epic
  keeps the memory-visualizer feature open.
- Admin analytics latency/SSE/Chart.js gap (gap-audit E10) — partially
  addressed by FEAT-062 (quality trends and per-model comparison exposed via
  `GET /api/v1/analytics/quality`) and by the static admin comparisons /
  leaderboard panel described above; still open: SSE live push, Chart.js
  widgets, and p50/p95/p99 latency percentiles (`quality` reports averages).
- Error monitoring alert rules CRUD, webhook notifications, and error grouping
  (gap-audit E11) — tracked by
  `FEAT-error-monitoring-alert-rules-crud-webhook-notifications-erro`.
- Engagement activity streaks, DAU/MAU, and achievements dashboard (gap-audit
  E13) — tracked by
  `FEAT-engagement-activity-streaks-dau-mau-achievements-dashboard`.