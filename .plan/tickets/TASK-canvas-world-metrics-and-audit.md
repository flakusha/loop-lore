<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Canvas world metrics and audit

**Status:** Not Started
**Priority:** medium
**Effort:** Medium

**Summary:**

Add bounded, metadata-only counters and an audit trail for in-chat canvas render/click activity, map-zone hit-tests, game-state warnings and travel-event dedupe decisions. Admin diagnostics only, opt-in, with no prompt text, content, secrets, tool arguments or error strings emitted.

**Context:**

`src/routes/metrics.ts:8-12,26-78` renders process gauges plus the harness block, and `src/routes/harness/prometheus.ts:42-49,86-118` already supplies reusable `counter()`/`labelledFamily()` helpers; no canvas/world family exists. Game-state failures are log-only (`src/game-state/service.ts:93-99,135-145`), the sole write audit in this domain is chat location (`src/chat/service/location-events.ts:33-53`, called at `src/routes/chats/extras.ts:72,121`), and `emitWorldEvent` appends no audit entry (`src/rpg/world-discovery/events.ts:39-67`). Travel dedupe is keyed on a wall-clock tick today (`.plan/tickets/BUG-travel-dedupe-key-uses-wall-clock-ms.md`), so a dedupe counter must be outcome-only. Telemetry surface ownership is undecided: define the surface with the telemetry owner before wiring anything; this is an acceptance gate, not a footnote.

**Acceptance Criteria:**

- [ ] The telemetry owner has signed off on counter names, labels and the audit sink before any wiring starts; without that decision this ticket stays unstarted.
- [ ] Opt-in `/metrics` exposes bounded counters for canvas render, canvas click, zone hit-test, game-state warnings and travel-event dedupe with outcome-only labels; no request, user, chat or asset identifiers.
- [ ] Structured admin audit entries record only `worldId`, event type and subject type/id for world-event and travel-dedupe decisions, using the existing audit convention.
- [ ] No prompt text, prompt hash, message content, asset bytes, secrets, tool arguments or error strings reach counters, logs or audit rows.
- [ ] With metrics disabled the render/click/hit-test/write paths are unchanged and no per-request counter allocation is added.
- [ ] Targeted metrics/prometheus tests and `typecheck:backend` pass.

**Epic:** .plan/epics/epic-analytics-observability.md
**Related:** .plan/tickets/TASK-prometheus-metrics-endpoint-opt-in.md, .plan/tickets/TASK-bound-world-event-log-growth-with-prune-job.md, .plan/tickets/TASK-publish-travel-tick-arrival-events-to-world-stream.md, .plan/tickets/BUG-travel-dedupe-key-uses-wall-clock-ms.md
**Caveats:** Owner decision gates the whole slice (define surface with telemetry owner before wiring); metadata only, no content or secrets; card/counter cardinality must stay bounded; TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability.
**Evidence:** src/routes/metrics.ts:8-12,26-78; src/routes/harness/prometheus.ts:42-49,86-118; src/game-state/service.ts:93-99,135-145; src/chat/service/location-events.ts:33-53; src/rpg/world-discovery/events.ts:39-67; .tmp/research/inchat-canvas-extra-gaps-backend-2026-12-05.md §6.
