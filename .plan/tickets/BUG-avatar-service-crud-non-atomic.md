<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: avatar-service create/update/delete run without a transaction

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Caveats:** TOCTOU, data races, partial failure, rollback

**Summary:**

Avatar create/update/delete perform unset-primary + insert/update/delete + link/unlink as separate auto-committed statements. Concurrent operations can leave zero or two primary avatars, or a half-linked avatar row.

**Context:**

Evidence: src/characters/services/avatar-service/crud.ts contains no transaction (spot-checked 2026-12-16). Distinct from ticketed TASK-EMOTION-AVATAR-REGEN-ATOMICITY-AND-SUBSET-REGRESSION-TESTS (emotion regen subset, not avatar CRUD). Sources: .tmp/research/remaining-followups-2026-12-13.md S3#15, .tmp/research/review-1212-still-open-1213.md FU-15, .tmp/intercom/FOLLOWUPS-research-1216.md S4.

**Acceptance Criteria:**

- [ ] Multi-step create/update/delete wrapped in one transaction
- [ ] Race test: concurrent creates leave exactly one primary avatar
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: f6bb8f1
