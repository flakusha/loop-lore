<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# OTel / `@elysiajs/opentelemetry` vs custom telemetry — decision

**Date:** 2026-12-13 · **Status:** Accepted
**Tickets:** `TASK-evaluate-elysia-opentelemetry.md`, `TASK-evaluate-elysiajs-opentelemetry-versus-custom-telemetry-modu.md` (one decision, not two evaluations)
**Not reopened:** `TASK-observability-telemetry.md` (Not Started)

## Decision

**Merge.** Keep `MetricsCollector` (`src/api-governance/telemetry/collector.ts`) as the single source of truth and add export *sinks* beside it; do not adopt `@elysiajs/opentelemetry` as the metric store. An Apache-2.0 OTel SDK / `@elysiajs/opentelemetry` remains an operator-accepted dependency decision if request-level tracing is wanted later — recorded here, never vendored into the tree (no copied upstream code, manifest, schema or spec; no AGPL/GPL source).

## Evaluation

| Axis | Finding |
|---|---|
| Overlap | Per-route requests, errors and latency quantiles already live in `MetricsCollector.snapshot()`. |
| Pros / cons | Pattern reference only: an Elysia tracing plugin adds trace context but a second metric store; the collector already feeds the Prometheus route. |
| Migration cost | Zero under merge — renderers consume `snapshot()`; adopting a new store would rewrite its consumers. |

## Consequences

- `renderOtlp` emits an OTLP-shaped JSON payload with vendor-neutral attributes only (`route`, `quantile`, counter name, `service.name`); no upstream wire schema is vendored.
- `renderMetricsJsonLines` emits one JSON object per line for log shipping. Structured audit records (who / what / result) stay where they already live: `src/routes/admin/audit.ts` and `.plan/tickets/FEAT-queryable-audit-store.md` (Done). The JSON-lines export complements, never replaces, that store.
- The collector endpoint is operator-provided via `TELEMETRY_OTLP_ENDPOINT` and referenced in docs only; no collector config or manifest is shipped.
- When opted in, `exportOtlp` POSTs the same snapshot via the shared `safeFetch` helper (manual redirects, bounded timeout) on each Prometheus scrape; a failed export never fails the scrape.
- Trade-off: no distributed trace context/propagation yet. Adding it means wiring the Apache-2.0 SDK at the request boundary — a separate decision, not this merge.
