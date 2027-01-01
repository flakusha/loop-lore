<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: avatar-service create/update/delete run without a transaction

**Status:** Done
**Priority:** medium
**Effort:** Small
**Caveats:** TOCTOU, data races, partial failure, rollback

**Summary:**

Avatar create/update/delete perform unset-primary + insert/update/delete + link/unlink as separate auto-committed statements. Concurrent operations can leave zero or two primary avatars, or a half-linked avatar row.

**Context:**

Evidence: src/characters/services/avatar-service/crud.ts contains no transaction (spot-checked 2026-12-16). Distinct from ticketed TASK-EMOTION-AVATAR-REGEN-ATOMICITY-AND-SUBSET-REGRESSION-TESTS (emotion regen subset, not avatar CRUD). Sources: .tmp/research/remaining-followups-2026-12-13.md S3#15, .tmp/research/review-1212-still-open-1213.md FU-15, .tmp/intercom/FOLLOWUPS-research-1216.md S4.

**Acceptance Criteria:**

- [x] Multi-step create/update/delete wrapped in one transaction
- [x] Race test: concurrent creates leave exactly one primary avatar
- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated


git issue: f6bb8f1

## Resolution (2026-12-30 re-verification)

Already fixed on dev. Verified against current source:

- `src/characters/services/avatar-service/crud.ts:100` — `createAvatar` wraps primary reset + insert + `linkAsset` in `withTransaction`.
- `src/characters/services/avatar-service/crud.ts:157` — `updateAvatar` wraps lookup + primary reset + update in `withTransaction`.
- `src/characters/services/avatar-service/crud.ts:215` — `deleteAvatar` wraps delete + `unlinkAsset` in `withTransaction`.
- Tests `src/characters/services/avatar-service/crud.test.ts:35-79` cover failed-create rollback and concurrent primary creates leaving exactly one primary.
- Targeted lane verification: `bun test src/characters/services/avatar-service/crud.test.ts` passed (part of 55 pass / 0 fail across 4 files).
