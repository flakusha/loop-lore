<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Opt-in perceptual hash for image assets

**Summary:** Opt-in 8x8 difference hash stored on image assets as a similarity signal, never a dedup key.
**Context:** Assets only had the exact SHA-256 content hash; near-duplicate images (re-encodes, resizes) were indistinguishable.
**Acceptance Criteria:** See the section below.

**Status:** In Progress
**Priority:** medium
**Effort:** Small
**Epic:** epic-multimodal-asset-reuse

## Summary

Adds a nullable `assets.phash` column (`src/db/migrations/049_asset_phash.ts`) and an opt-in
`assets.perceptualHash` config flag (`packages/core/src/config/sections/assets.ts`,
`ASSETS_PERCEPTUALHASH`, default `false`). When enabled, multipart/voice image uploads through
`handleUpload` -> `createAsset` compute a versioned 8x8 difference hash
(`dhash8x8:v1:<16 lowercase hex>`, `packages/assets/src/assets/service/phash.ts`) with a bounded
5 s sharp decode.

The hash is a similarity signal only: it is never part of the SHA-256 dedup key or the
`uq_assets_owner_content_*` partial indexes, so it can never collapse two asset rows. Best-effort
like thumbnails: decode failure or timeout leaves the upload intact with a NULL value, encrypted
assets are skipped (a hash of the plaintext would fingerprint the secret image), and a dedupe hit
backfills a NULL hash on the winner row from the same bytes. Generated-image paths (`dedupe:
false`) do not compute it yet.

## Acceptance Criteria

- [x] Migration `049_asset_phash` adds nullable `assets.phash text` with no default; existing rows and non-opt-in uploads stay NULL.
- [x] `assets.perceptualHash` (default false) is wired from config through `handleUpload` to `createAsset`.
- [x] The value never participates in the dedup key or the partial owner/content indexes.
- [x] Encrypted assets are skipped; decode failure or the 5 s timeout yields NULL without failing the upload.
- [x] A dedupe hit fills a NULL hash on the existing row.
- [x] Tests pin the fixture dHash, flag off/on, encrypted skip, dedupe backfill and failure paths.
- [ ] Landed on dev; generated plan artifacts refreshed post-merge.