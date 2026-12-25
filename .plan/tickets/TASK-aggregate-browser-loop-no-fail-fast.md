<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Browser test loop must aggregate, not fail-fast

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Done
**Priority:** high
**Effort:** Small
**Epic:** epic-testing-qa

## Summary

The fail-fast premise of this ticket is stale. The browser loops no longer use
`|| exit 1`; both the package script and the CI job delegate to aggregating
runners that execute every `*.browser.ts` file, report all failures, and exit
non-zero.

- `package.json:66` — `test:e2e:browser` runs `scripts/run-browser-tests.ts`.
- `package.json:67` — `test:e2e:browser-qa-subset` runs `scripts/run-browser-qa-subset.ts`.
- `.github/workflows/ci.yml:230-233` — the `test-browser` job runs `bun run
  test:e2e:browser`, i.e. the same aggregating runner.

The old fail-fast lines are gone from the tree: `grep "exit 1"` matches neither
`package.json` nor `.github/workflows/ci.yml`.

## Where

- `scripts/run-browser-tests.ts:54-93` — failure list, worker pool
  (`BROWSER_JOBS`, default 2), aggregate summary, `process.exitCode = 1`.
- `scripts/run-browser-qa-subset.ts:50-89` — same model over the curated
  `tests/e2e/flows/browser/qa-subset.txt` list.
- `scripts/check/parallel/gate-table.mjs:252` — the advisory
  `e2e - browser (qa subset)` gate.

## Acceptance Criteria

- [x] Both package and CI loops execute every `*.browser.ts` file before exiting.
- [x] Final exit code is non-zero when ANY file fails.
- [x] Controlled `a-fail` + `b-pass` pair shows both files ran and exit is 1.
- [x] Output identifies which files failed (not just the first).

## History

The cited fail-fast forms did exist, but were replaced long ago:

- `b117e66f6` (2026-07-24) introduced the fail-fast package loop
  `for f in ...; do bun test --max-concurrency=1 "./$f" || exit 1; ...`
- `892a9f6bd` (2026-07-30) introduced the CI `test-browser` job with the same
  `|| exit 1` shape.
- `0f3d2a643` (2026-09-26) replaced the package fail-fast loop with an
  aggregating shell loop (`status=0; ... || status=1; ... exit $status`).
- `46d41c358` (2026-09-26) replaced both the CI shell loop and the package
  shell loop with `scripts/run-browser-tests.ts`, which runs every file through
  a bounded worker pool and aggregates failures.

## Verification (2026-12-03, worktree `next-stab-gates-1203` @ `fabfd9033`)

Controlled `a-fail` / `b-pass` pair, run against a byte-identical copy of
`scripts/run-browser-tests.ts` in a throwaway `.tmp/probe/browser/` tree (no
tracked files added):

```
BROWSER_JOBS=1
Running ./tests/e2e/flows/browser/a-fail.browser.ts...
(fail) a-fail
 0 pass
 1 fail
Running ./tests/e2e/flows/browser/b-pass.browser.ts...
 1 pass
 0 fail
Browser suite failed: 1/2 files failed:
 - ./tests/e2e/flows/browser/a-fail.browser.ts
EXIT=1
```

`b-pass` ran to completion after `a-fail` failed (no fail-fast), the summary
names the failing file, and the process exit code is 1. The default
`BROWSER_JOBS=2` run reports the same aggregate result (`1/2 files failed`,
`EXIT=1`).

Closing as Done/already-shipped: the aggregation behavior this ticket asked
for is implemented and verified; only the stale citations needed correcting.


git issue: 41b26ce
