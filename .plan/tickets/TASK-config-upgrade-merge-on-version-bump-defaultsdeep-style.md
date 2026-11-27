<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Config upgrade merge on version bump (defaultsDeep-style)

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** first-run-auto-setup
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

On boot, if a promoted config file exists and its schema version/key-set is older than the current binary defaults, merge missing keys via defaultsDeep-equivalent with a key-migration map; rewrite atomically; log 'config upgraded: N keys added'. Preserve user edits (never overwrite present keys). No-op when current. Migration map documented. Under epic-first-run-auto-setup. Trigger: version bump only (not every boot).

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated
