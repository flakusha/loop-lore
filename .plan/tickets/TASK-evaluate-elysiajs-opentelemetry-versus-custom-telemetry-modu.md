<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Evaluate @elysiajs/opentelemetry versus custom telemetry module

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Not Started
**Priority:** low
**Effort:** Small
**Epic:** epic-http-protocol-features

## Summary

loop-lore has a custom telemetry module (src/telemetry/). Elysia offers @elysiajs/opentelemetry for request-level tracing. Evaluate whether adopting it unifies request tracing with the existing module, or whether the custom module already covers the need. References epic-observability-telemetry. Acceptance: a written evaluation (pros, cons, migration cost, overlap) with a recommended decision; no code change required by this ticket.

## Acceptance Criteria

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated
- [ ] Converge with `TASK-evaluate-elysia-opentelemetry.md` into one written decision (adopt / keep / merge), with `MetricsCollector` as the single source of truth — loop-lore-native from described behavior only; an Apache-2.0 OTel SDK / `@elysiajs/opentelemetry` is a decision to record, not a vendored source; no copied upstream code/manifest/schema/spec; comparator ≤1 line, pattern reference only; no AGPL/GPL source.
- [ ] Add one OTLP sink beside `src/api-governance/telemetry/prometheus.ts` reading the same `MetricsCollector`; config flags via `src/telemetry/config.ts`; vendor-neutral attributes only — loop-lore-native from described behavior only; no vendored/copied upstream code/manifest/schema/spec; comparator ≤1 line, pattern reference only; no AGPL/GPL source.
- [ ] JSON-lines log export cross-linked to `src/routes/admin/audit.ts` and `FEAT-queryable-audit-store.md` (Done); collector endpoint referenced in docs only, no vendored collector config — loop-lore-native from described behavior only; no vendored/copied upstream code/manifest/schema/spec; comparator ≤1 line, pattern reference only; no AGPL/GPL source.

Scope note: the decision above is shared with `TASK-evaluate-elysia-opentelemetry.md` (one decision, not two evaluations); `TASK-observability-telemetry.md` is Not Started and is not reopened here.
