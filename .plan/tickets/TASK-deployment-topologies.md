<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Epic 25: Deployment Topologies & Packaging — Implementation Plan

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Not Started
**Priority:** Medium
**Effort:** Large
**Epic:** epic-deployment-topologies

## Summary

Implementation for Epic 25: Deployment Topologies & Packaging — Implementation Plan

## Linked Epics

- `epic-deployment-topologies.md`
- `FEAT-liveness-readiness-endpoints-opt-in-config.md` (`/ready` already ships; opt-in flag)
- `BUG-db-type-postgres-accepted-but-no-postgres-runtime.md` (SQLite-only decision)

## Acceptance Criteria

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated
- [ ] `deploy/helm/` slice: chart values wire the opt-in `observability.health.enabled` flag and expose `/health/live` + `/health/ready` probes; probes stay unmounted by default per `FEAT-liveness-readiness-endpoints-opt-in-config.md`.
- [ ] `docs/spec/deployment.md` records the SQLite-only decision (no Postgres runtime) and links `BUG-db-type-postgres-accepted-but-no-postgres-runtime.md`.
