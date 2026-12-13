<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Author docs/spec/deployment.md with the SQLite vs Postgres ACID matrix

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-data-integrity-acid

**Summary:**

No description provided.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated

## Documented decision

Record the honest decision: loop-lore runs SQLite-only today. The `db type = postgres` config value is accepted by validation but has no Postgres runtime (`BUG-db-type-postgres-accepted-but-no-postgres-runtime.md`, Done); do not claim ACID parity or a supported Postgres deployment. Name SQLite durability settings concretely and mark Postgres as an unbuilt option.

## Acceptance Criteria (decision record)

- [ ] `docs/spec/deployment.md` states SQLite-only runtime; Postgres is a config dialect option only, not a supported backend.
- [ ] The SQLite vs Postgres ACID matrix records what SQLite actually guarantees here and marks Postgres cells as unimplemented.
- [ ] Cross-link `BUG-db-type-postgres-accepted-but-no-postgres-runtime.md` and `TASK-deployment-topologies.md`.
