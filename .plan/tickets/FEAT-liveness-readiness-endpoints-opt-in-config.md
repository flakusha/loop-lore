<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# FEAT: Liveness and readiness endpoints (opt-in by config)

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Done
**Status Note:** Premise corrected 2026-12-13 — `/ready` already ships; no work remains.
**Priority:** medium
**Effort:** Medium
**Epic:** epic-api-telemetry
**Related:** TASK-prometheus-metrics-endpoint-opt-in, TASK-observability-config-section

## Summary

Add `/health/live` (liveness) and `/health/ready` (readiness) endpoints alongside the
existing `/api/health`, gated behind an opt-in config flag so they are disabled by
default and only exposed when an operator enables observability.

## Context

2026-12-13 premise correction: `/health/ready` already ships (landed on dev as `7c8cf4b`) alongside `/health/live`, with the opt-in `observability.health.enabled` gate. The original premise ("no readiness endpoint" / "no per-endpoint opt-in") was stale. This Done ticket records the correction; no new implementation is implied.

## Direction

1. Liveness `/health/live`: returns 200 as long as the HTTP server accepts the
   request; never inspects the DB or providers. Always cheap, no auth.
2. Readiness `/health/ready`: returns 200 only when the DB responds and required
   subsystems (config loaded, migrations applied) are initialized; 503 otherwise
   with a machine-readable reason.
3. Both endpoints off by default. A new observability config section gates them
   (`observability.health.enabled`), so an operator opts in explicitly. When
   disabled, the routes are not mounted (not just hidden behind 404).

## Acceptance Criteria

- [ ] `/health/live` returns 200 without touching DB/providers when enabled.
- [ ] `/health/ready` returns 200 when DB is reachable, 503 + reason when not.
- [ ] Both are absent (unmounted) when the opt-in flag is false (default).
- [ ] Existing `/api/health` behavior unchanged.
- [ ] Tests cover enabled/disabled and ready/live happy + failure paths.
- [ ] `bun run check` green.
