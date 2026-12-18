<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: import bytes-seam core extraction

**Status:** Done
**Priority:** high
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Extract a bytes→actor import core from `src/routes/import/handle.ts` (research §1/§8 P0) so remote downloads feed `Buffer`s into the same CHARX/standard split, `parseCharacterCard`, `validateCharacter`, `importActor` (`src/routes/import/actor.ts`) as file uploads. Upload behaviour unchanged.

**Acceptance Criteria:**

- [ ] New core entry (e.g. `importFromBytes(bytes, filename, database, userId, uploadDir, opts?)`) used by `handleImport`; multipart parsing stays in the handler
- [ ] Optional provenance opts (`source` host/path/url/fetchedAt) stored via existing `cardSettings()` extensions blob, mirroring `src/routes/characters/card.ts:70`
- [ ] Existing import suites (`src/routes/import/*.test.ts`, `import-route.test.ts`) pass unmodified
- [ ] No schema change in this slice

**Context:** See research doc character-hosting-platforms-download-integration-plan-2026-12-17 in .tmp/research.

## Resolution

Shipped on branch `char-sources-1217`: 0b6ac89d8 (bytes seam under URL import; multipart route delegates to it). Size-gate splits + gate fixes in 0f06bcd3a/f5c0121ad.
