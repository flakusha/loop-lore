<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: CI docs drift gate in PR checks

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-docs-reconciliation
**Tags:** docs, ci
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Promoted from REVIEW-ticket-gaps-1216.md (proposed filing 3, P2).

Problem/Evidence:

- `api-doc-drift` and `plan:artifacts:check` run fail-closed only in `deploy.yml`; `pr-checks.yml` does not run them, so doc drift is caught post-merge instead of pre-merge.

**Acceptance Criteria:**

- [ ] `api-doc-drift` runs fail-closed in `pr-checks.yml`.
- [ ] `plan:artifacts:check` runs fail-closed in `pr-checks.yml`.
- [ ] Drift introduced on a branch fails the PR check before merge.

git issue: 3f257ab
