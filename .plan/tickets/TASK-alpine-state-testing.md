<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Alpine Component-State Testing Harness

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Not Started
**Priority:** High
**Effort:** Medium
**Type:** Feature Task / Test Infrastructure
**Tags:** testing, e2e, browser, alpine, playwright
**Epic:** epic-testing-qa

## Summary

The browser e2e suite currently asserts DOM **presence** (`state: "attached"`) and **global stores only** (`Alpine.store('ui'/'sidebar')`). It never reads **component-local reactive state** (`chatState()` etc.), so Alpine state bugs — typo'd template variables, missing state defaults, hydration aborts — pass silently. Main point of this task: add a component-state harness and migrate the Alpine browser tests onto it.

## Core Features

- `getAlpineData(page, selector): Promise<Record<string, unknown>>` in `tests/e2e/helpers/htmx-alpine.ts`
  - Read component state via `el.__x.getUnobservedData()` (preferred) or `Alpine.$data(el)`.
  - Return a plain clone safe to assert on (unobserved data keeps functions intact; strip Alpine Proxy).
- `waitForAlpineState(page, selector, predicate, timeoutMs?)` — web-first polling until predicate holds, replacing fixed `page.waitForTimeout(...)` sleeps.
- Mirror of `getAlpineStore` that works on **any** `Alpine.store(name)` and **component** state.

## Acceptance Criteria

- [ ] `getAlpineData` reads full `chatState()` reactive surface (verified: `chats`, `filteredChats`, `activeChat`, `isGenerating`, …) at runtime
- [ ] `waitForAlpineState` retries until state meets predicate; fails with clear timeout error otherwise
- [ ] Migrate `htmx-alpine.browser.ts` + `chat-flow.browser.ts` off `attached`-presence and fixed sleeps onto state assertions where intent is reactivity
- [ ] After BUG-alpine-init-hydration is fixed, `Chat list selection` reasserts a rendered `.nav-item` per seeded chat
- [ ] Full browser suite green: `for f in tests/e2e/flows/browser/*.browser.ts; do bun test --max-concurrency=1 "./$f" || exit 1; done`
- [ ] No new fixed-sleep waits introduced

## Files

- `tests/e2e/helpers/htmx-alpine.ts` — add helpers
- `tests/e2e/flows/browser/htmx-alpine.browser.ts` — migrate
- `tests/e2e/flows/browser/chat-flow.browser.ts` — migrate

## Notes / Verification

- Component-state read via `Alpine.$data(el)` confirmed working in a live Probe: returns keys `isGenerating`, `chats`, `filteredChats`, `activeChat`, `rpgStats`, … (13 pass / 4 fail current baseline; root timeout is BUG-alpine-init-hydration).
- Use Playwright web-first assertions (locator+expect) where applicable; avoid `waitForTimeout`.

## Resolution (2026-12-31, beyond-0101b lane B) — PARTIAL (named files done; full-suite AC open)

`getAlpineData` and `waitForAlpineState` exist in `tests/e2e/helpers/htmx-alpine.ts` (component state via `__x.getUnobservedData()`/`Alpine.$data`, web-first polling with clear timeout error). Adopted in `chat-flow.browser.ts`, `chat-state.browser.ts` (`getAlpineData` on `[x-data='chatState()' ]`), `htmx-alpine.browser.ts`, and many later suites.

This lane removed the last three fixed sleeps in `htmx-alpine.browser.ts` (post-Escape store/sidebar assertions now poll via `waitForFunction`). Remaining: full browser-suite-green AC not re-verified here (bounded to the touched spec) and sleeps in suites outside this ticket's named files.
