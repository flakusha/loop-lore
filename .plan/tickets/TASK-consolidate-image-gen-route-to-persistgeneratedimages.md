<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Consolidate image-gen-route to persistGeneratedImages

**Status:** Done
**Priority:** low
**Effort:** Medium
**Epic:** epic-comfyui-first-class-citizen

**Summary:**

Two parallel code paths for the same operation. image-gen-route.ts:162-205 inlines createAsset+linkAsset per image instead of using persistGeneratedImages. persistGeneratedImages (persist-generated.ts) is the shared generation→asset persistence contract. Fix: image-gen-route should delegate to persistGeneratedImages, or the contract should be extended and both callers updated.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated

## Resolution

Reconciled 2026-12-16 vs dev `6316cec5d` (lane C). Evidence:
`src/generation/image-gen-route.ts:9` imports `persistGeneratedImages`
and :535 delegates persistence to it; a grep of the route finds no
remaining inline `createAsset`/`linkAsset` calls (verified in this
lane). Test coverage present in `image-gen-route.test.ts` (not re-run
here). The inline-persistence Summary above is superseded.
