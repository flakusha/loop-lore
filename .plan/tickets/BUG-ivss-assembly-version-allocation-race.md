<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: IVSS fragment assembly version-allocation race

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Caveats:** TOCTOU, data races, parallelism, idempotency

**Summary:**

Concurrent fragment-assembly calls can allocate the same version number for IVSS fragments (compute-max-then-insert without a unique guard or retry), so two assemblies collide on one version or one fails with a raw constraint error.

**Context:**

Evidence: src/generation/ivss/assembly.ts version allocation carries a ponytail note naming exactly this race (verified 2026-12-14). Sources: .tmp/intercom/PLAN-index-1214g.md S2 #11, .tmp/intercom/FOLLOWUPS-intercom-1216.md ivss section, .tmp/intercom/FOLLOWUPS-research-1216.md S8. Adjacent feature ticket TASK-ivss-continuation-and-assembly.md owns multi-input assembly; this ticket owns only the allocation atomicity.

**Acceptance Criteria:**

- [ ] Version allocation atomic (unique constraint + bounded retry, or transactional max+insert)
- [ ] Concurrent assembly test: distinct versions, no raw constraint failure surfaced
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: 1898d81
