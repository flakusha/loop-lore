<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Consolidate per-command assistant confirm flows into a shared approval gate

**Status:** Not Started
**Priority:** low
**Effort:** Medium
**Epic:** epic-assistant-entity-access
**Tags:** assistant, approval, refactoring
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Each write command hand-rolls its own preview->confirm->apply flow (apply/adapt/duplicate/import/link/create/world-update/item-transfer; see apply.ts, adapt.ts, duplicate.ts, import.ts, link.ts, worlds-mutate.ts, items-instance.ts). Extract one shared approval gate (pending-action store + respond path + typed envelope) and adopt it per command. Pure refactor, no behaviour change; composes after the guard review tier / judge / audit layers. Triage evidence: .tmp/intercom/FIXED-nc-mutation-approval-triage-2026-11-29.md.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated
