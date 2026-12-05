<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# BUG: External tool timeout discards already-read stdout

**Status:** Done

**Priority:** Medium

**Effort:** Small

**Epic:** epic-harness-integration

**Caveats:** TOCTOU: n/a, security: partial output still passes through the existing sanitizer, authorization: unchanged tool role gate, parallelism: one child per call, partial failure: partial output is the failure payload, rollback: revert to dropping output, stale state: n/a, data races: n/a, idempotency: timeout result carries a truncated flag, observability: truncated flag visible to the model

**Summary:**

When `runExternal` kills a child on timeout, stdout already read is thrown away; the model sees only "timed out after Nms", losing useful partial output from a long call.

**Context:**

Verified 2026-12-03 (`.tmp/research/harness-call-queue-timeouts-cancel-2026-12-03-lolo-only.md:104-106` and recommendation 1 at `:108-112`, opencode-#63752 class): `src/harness/external-tools.ts:113-160` funnels both `rtk_run` and `ctx_call` through one `runExternal`; `:128-133` kills the child and rejects with the timeout message, while `:162-171` (`toResult`) builds the error result from stderr only. The read is already capped at `MAX_EXTERNAL_OUTPUT_BYTES = 64 KiB`, so attaching what was read needs no new cap.

**Acceptance Criteria:**

- [ ] On timeout, the error result carries the partial stdout read before the kill, with the existing `truncated` flag; stderr handling is unchanged.
- [ ] The attached bytes respect the existing 64 KiB output cap and pass the same output sanitization path as success results.
- [ ] Unit test with a child that writes a marker, then sleeps past a short `timeoutMs`: assert the marker appears in the timeout result and the child is killed.
- [ ] `bun run check` green.

## Related Files

git issue: d202b7a

- `src/harness/external-tools.ts` (`runExternal`, `toResult`, `readCapped`)
- `src/assistant/commands/external-tools.ts` (chat render cap)

**Resolution:** Already fixed on dev by landings df2eaf88d, ff07e8148.
**Related:** `.tmp/research/harness-call-queue-timeouts-cancel-2026-12-03-lolo-only.md` (§6–7), `epic-harness-integration.md`