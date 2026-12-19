<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# PERF: gallery uploadChatAssets runs uploads sequentially

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Done
**Priority:** medium
**Priority Tier:** P3
**Effort:** Small
**Area:** gallery
**Source:** reconcile review (Scout Batch C — GAL-2)

## Evidence

`src/frontend/alpine/chat-utils/gallery.ts:98-140` — `uploadChatAssets` iterates with `for (const file of files) { await upload(file); }`. Each upload waits for the previous.

## Impact

20 assets × 2s upload = 40s total. Trivially parallelizable.

## Fix

```ts
await Promise.all(files.map(file => uploadChatAsset(file)));
```

If server or DB has writeconcurrency concerns, add a concurrency limit via `p-limit`.

## Verification

- Performance test: 20 files → wall-clock ≤ 2× single upload (parallelization confirmed).

## Acceptance Criteria

- [x] All uploads in parallel
- [x] Error in one file does not cancel others


git issue: 32ab8c3

## Resolution

2026-12-19 bookkeeping close of an already-shipped fix (no code change); claim re-verified against dev.

- `src/frontend/alpine/chat-utils/gallery.ts:181` uses `await Promise.allSettled(` over `fileList.map(async (file,) => {` (`:182-227`), with the upload at `:187` and asset link at `:203-207` inside the concurrent map.
- Per-file `try/catch` at `:186` and `:221-226` plus `Promise.allSettled` isolate a single file failure from the others.
