<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Honkbox image-edit route provider case

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-platform-integrations
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

ImageEditBackend admits honkbox (packages/assets image-edit types) but getProvider has no honkbox case, so a backend-honkbox HTTP call 500s; no builtin template lists honkbox in its backends so the 400 template-backend guard fires first. Honkbox is reachable today only via the imgedit command path. Either add the getProvider case plus honkbox template backends, or drop honkbox from the union so the type stops advertising an unexecutable backend. Acceptance: getProvider handles honkbox and one builtin template lists it, or the union no longer contains honkbox; tests passing; docs updated.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated
