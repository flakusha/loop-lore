<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: First-run welcome surface (banner or /setup route)

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** first-run-auto-setup
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Dismissible first-run welcome on main chat view when GET /api/v1/setup/state reports ok:false, linking to provider wizard + /doctor; auto-dismiss once ok:true; manual dismiss persisted in system_config (instance-wide). Alternative: dedicated /setup route with redirect-on-first-boot for headless/agent deploys. Operator to pick approach. Under epic-first-run-auto-setup / epic-provider-connection-wizard.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated
