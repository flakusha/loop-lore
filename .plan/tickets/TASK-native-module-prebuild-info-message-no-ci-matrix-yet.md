<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Native module prebuild info message (no CI matrix yet)

**Status:** Not Started
**Priority:** low
**Effort:** Small
**Epic:** first-run-auto-setup
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Print an info-level message at build time when cargo is absent and the pure-TS fallback is used, so users know native accel is unavailable. No CI prebuilt artifacts; tracked as future packaging opt-in (a9c13bd).

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated
