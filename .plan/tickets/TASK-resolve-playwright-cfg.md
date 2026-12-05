<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Resolve dead playwright.config.ts

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Done
**Priority:** Medium
**Effort:** Small
**Type:** Feature Task / Test Infrastructure
**Tags:** testing, e2e, playwright, config
**Epic:** epic-testing-qa

## Summary

`playwright.config.ts` defines the full Playwright test surface (`testDir`, `projects`, `retries`, `trace`, `reporter`, viewport, action/navigation timeouts) — but browser tests run via **`bun test ./tests/e2e/flows/browser/*.browser.ts`**, which never reads it. Only `chromium.launch()` in `tests/e2e/helpers/browser-server.ts` actually runs. The config is dead/misleading.

Pick one direction and commit:

- **Option A — adopt `@playwright/test` runner:** move `*.browser.ts` to the Playwright test runner (gains web-first `expect` polling, per-test fixtures, auto trace/screenshot/retries, parallel-safe isolation). Requires a `webServer`/fixture that boots the test server via `createBrowserTest`; heavier migration.
- **Option B — delete the dead config:** keep `bun test` + Chromium library, remove `playwright.config.ts`, fold any genuinely-used settings (viewport) into `browser-server.ts`.

## Acceptance Criteria

- [x] Repo state matches the chosen option (documentation-only config, explicitly labelled)
- [x] Browser suite still runs via the documented `bun test` command (no command change)
- [x] `test:e2e:browser` / CI `test-browser` steps unchanged (command unchanged)

## Resolution (2026-12-03)

**Chosen: documentation-only (repo truth), not Option A or B.** The config already declares itself documentation-only; the runner has always been `bun test` with a raw `chromium.launch()` in `tests/e2e/helpers/browser-server.ts`. Keeping it records the effective contract without a misleading live config. No `package.json` / CI command changes are needed.

`@playwright/test` adoption is declined: the current runner already gives per-file process isolation, ephemeral ports and per-file DBs, and no observed browser failure is a runner defect. The live viewport is set in `browser-server.ts`; live concurrency is `BROWSER_JOBS=2` in `scripts/run-browser-tests.ts`. A decision comment recording all of this was added to `playwright.config.ts`. This closes the ticket alongside `TASK-e2e-browser-reliability-hardening`.

## Files

- `playwright.config.ts`
- `tests/e2e/helpers/browser-server.ts`
- `package.json` (`test:e2e:browser`, `test:e2e:smoke`)
- `.github/workflows/ci.yml` (`test-browser` job)

## Note

Superseded by the Resolution section above; the prior Option A/B recommendation is kept only as history.
