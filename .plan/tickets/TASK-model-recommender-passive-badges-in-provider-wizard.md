<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Model recommender passive badges in provider wizard

**Status:** Not Started
**Priority:** low
**Effort:** Small
**Epic:** epic-provider-connection-wizard
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Surface llmfit fit badges in the provider wizard by category (general/aux/etc.) and content class (censored/base/uncensored) based on use case. No one-click auto-select; llmfit remains a passive badge source. Consumes fit-lookup + model_rankings.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated
