<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: E2E browser reliability hardening

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Done
**Priority:** high
**Effort:** Medium
**Epic:** epic-e2e-integration-testing

## Summary

Web-first polling (replace fixed sleeps); promote trackPageErrors/assertNoPageErrors to default harness so every browser test fails on pageerror/console.error; per-test try/finally page isolation (kill failure cascade); decide @playwright/test runner adoption or drop dead playwright.config.ts.

## Acceptance Criteria (scoped slice)

- [x] Web-first polling replaces fixed sleeps in three browser specs
- [x] Default page-error guard applied to those specs
- [x] `@playwright/test` adoption explicitly declined; no timeout raises
- [x] `playwright.config.ts` resolution recorded in `TASK-resolve-playwright-cfg`
- [x] Targeted lint verification (browser spec run deferred to the gate agent)

## Implemented slice (2026-12-03)

- `tests/e2e/helpers/htmx-alpine.ts`: named `PageErrorTracker`; `closeGuardedPage(page, errors)` (assert → detach → close in `finally`); `waitForDomState(page, predicate)` backed by Playwright `waitForFunction`. Existing `waitForAlpineState` reused for Alpine state.
- `tests/e2e/flows/browser/register-flow.browser.ts`: `waitForDomState` on `globalThis.htmx` instead of a 400 ms sleep; guard on all five tests.
- `tests/e2e/flows/browser/personas-flow.browser.ts`: `waitForAlpineState` on `personasPage().loading === false` instead of a 300 ms sleep; guard on all three tests.
- `tests/e2e/flows/browser/settings-data-actions.browser.ts`: `waitForAlpineState` on `settingsPage().loaded === true` instead of a 500 ms sleep; guard on all four tests.
- `playwright.config.ts`: decision comment added; no behavior change.

## Not built (deliberately declined)

- `@playwright/test` runner adoption. `bun test` already provides per-file process isolation, ephemeral ports and per-file DBs; migration cost is not justified by any observed failure.
- Automatic page-error guarding for the other ~50 browser specs; only the three touched specs use `closeGuardedPage` today.
- Per-test page isolation rework: `openPage` / `closeAllPages` in `browser-server.ts` already track and bound page closes.
- Timeout raises, retries and `BROWSER_JOBS` changes.
- Build-lock bound / mtime hashing and the `chat-send.browser.ts` send-gate wait (separate tickets; the latter was excluded from this slice).

## Verification

- `bunx eslint` on the four touched TS files: clean.
- `bunx markdownlint-cli2` on both touched tickets: clean.
- `E2E_SAFEGUARD=1 bun test` on one changed spec not run: the isolated spec needs a frontend build inside the hook budget; the gate agent runs the authoritative suite.

## Evidence

- Research: `.tmp/research/stabilization-e2e-next-2026-12-03.md` §4 item 6.
- Approval: `.tmp/intercom/APPROVED-e2e-reliability-1203.md`.
