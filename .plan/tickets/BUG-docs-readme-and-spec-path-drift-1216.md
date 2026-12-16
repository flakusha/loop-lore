<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: Docs README and spec path drift 1216

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-docs-reconciliation
**Tags:** docs
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Promoted from REVIEW-ticket-gaps-1216.md (proposed filing 1, P2).

Problem/Evidence:

- `docs/README.md:26` carries stale PostgreSQL wording; `docs/README.md:73` shows a stale `.plan/` tree.
- `character-world-boundary.md` and `group-chat.md` point at stale `src/` paths; older specs show systematic route drift.
- No `src/` path-existence check exists yet (docs-coverage section 5.1-5.3, 5.6).

**Acceptance Criteria:**

- [ ] README PG wording and `.plan/` tree fixed (`docs/README.md:26`, `:73`).
- [ ] Stale `src/` paths repointed in `character-world-boundary.md`, `group-chat.md`, and older specs with route drift.
- [ ] Path-existence check script added per docs-coverage 5.1-5.3, 5.6 and green.
- [ ] Cross-ref `TASK-author-docs-spec-deployment-...` kept adjacent, not duplicative.

git issue: 56079af
