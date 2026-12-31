<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->
# TASK: dataset export layer SFT DPO image audio

**Summary:** Chat-derived dataset export layer (SFT, DPO, image, audio).
**Context:** Follows the D1 deterministic SFT builder and export route landed on dev; DPO/image/audio export remains open.
**Acceptance Criteria:** SFT/DPO/image/audio dataset export formats with deterministic fingerprints and redacted exports.
**Effort:** (none captured)

**Status:** In Progress
**Priority:** medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

Imported from git issue 64d38ce.

git issue: 64d38ce

## Status Note

In Progress — D1/SFT slice landed on dev in `b1cb30d18` + `52c79db9c`: deterministic chat-derived SFT builder (`src/datasets/build.ts`, `export-chat.ts`, `types.ts`), BLAKE3 manifest fingerprint, and redacted export route (`src/routes/datasets/export.ts`) with colocated tests. DPO/image/audio export forms and trainer seams are still unshipped.
