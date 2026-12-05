<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: Export zips asset storage_path rows without storage-root containment

**Status:** Done
**Priority:** high
**Effort:** Medium
**Epic:** epic-assistant-entity-access
**Tags:** security, assets, export
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

src/routes/export-shared/assets.ts:23 (exportAssetsToZip) reads the DB-controlled assets.storage_path with no storage-root containment check; an asset row pointing outside the upload root has its content copied into the requesting user's export zip. Confirmed by probe — evidence .tmp/intercom/FIXED-nc-security-regression-redos-paths-2026-11-29.md. Fix lane nc-export-storage-path-containment is in flight.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated
**Resolution:** Already fixed on dev by landing e38a33e27.
