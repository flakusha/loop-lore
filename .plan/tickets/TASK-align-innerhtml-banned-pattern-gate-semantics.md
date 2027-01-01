<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Align innerHTML + banned-pattern gate semantics

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Done
**Priority:** high
**Effort:** Small
**Epic:** (none — hygiene/self-contained)

## Summary

Two semantic mismatches in the runner-gate contracts:

1. **B4** — `scripts/check-frontend-innerhtml-xss.ts` prints "(advisory)" and warns on findings (lines 15-18, 145-168), but the runner invokes it without `|| true` (`scripts/check-parallel.mjs:318`), so findings BLOCK. The label and behavior disagree.
2. **B5** — `scripts/check-frontend-banned-patterns.ts` exits 1 on findings (the reporter emits 163 findings today), but the runner appends `|| true` (`scripts/check-parallel.mjs:321`). Findings are discarded silently — the gate cannot fail, but it cannot inform either.

## Where

- scripts/check-frontend-innerhtml-xss.ts (header banner lines 14-18, warning logic 145-168)
- scripts/check-frontend-banned-patterns.ts (header banner)
- scripts/check-parallel.mjs (lines 317-321)

## Acceptance Criteria

- [x] innerHTML script's header banner matches runner behavior (advisory → non-blocking label matches `|| true`; blocking → drop "advisory" text and remove `|| true`).
- [x] banned-pattern output is captured in the runner's `nonBlocking` report (visible findings, green gate) rather than discarded.
- [ ] A controlled banned-pattern finding appears in the check report's `nonBlocking` section.
- [x] InnerHTML stays blocking on real findings (current behavior preserved unless explicitly downgraded).

## Resolution

2026-12-19 bookkeeping close of an already-shipped fix (no code change); claim re-verified against dev.

- `scripts/check-frontend-innerhtml-xss.ts:15` says the checker runs as a correctness gate and `:160` banner says `(blocking)`; `scripts/check/parallel/gate-table.mjs:248` registers it as blocking.
- `scripts/check/parallel/nonblocking.mjs:72-95` runs `scripts/check-frontend-banned-patterns.ts` and pushes its output into `notes`; `scripts/check-parallel.mjs:138` calls `runNonBlockingChecks(nonBlocking,)`.
- The "controlled banned-pattern finding appears in the check report's nonBlocking section" box is left unticked: `scripts/check/parallel/nonblocking.test.ts` stubs only version/markdown checks and does not drive a controlled banned-pattern finding through the report.


git issue: 08d2d8f
