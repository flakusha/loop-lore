<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Emotion catalog endpoint

**Status:** Not Started
**Priority:** Medium
**Effort:** Small
**Epic:** epic-emotion-avatar-message-binding
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Read-only GET endpoint exposing the emotions catalog (`5898fba14`, on the unlanded `next-wave-1224a` branch at filing).

**Context:**

Filed by the 2026-12-24 plan reconciliation (A7, Cluster N). `5898fba14` verified NOT a dev ancestor 2026-12-24. Dedupe check: no existing emotion-catalog ticket found. Lands with the `next-wave-1224a` stack; actualization tracked by `TASK-next-wave-1224a-landing-actualization`. Git issue `654a4ae`.

**Acceptance Criteria:**

- [ ] Read-only emotions catalog endpoint available on dev after `next-wave-1224a` lands
- [ ] Endpoint covered by tests at landing
