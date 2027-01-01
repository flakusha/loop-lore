<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: 1.0.0 THEME 4: Mobile-ready web without a native package

**Status:** In Progress
**Priority:** medium
**Effort:** Medium

**Summary:**

Rationale: No embedded-backend app: Bun ships no iOS/Android target, so ship a thin client over /api/v1+SSE. The layout tier ships (767/768/479px + 44px targets); the PWA shell/outbox and the context-share memory budget also shipped. Remaining work is verification and polish on the shipped surfaces, not new builds.

Feeds: mobile-packaged-feasibility-2026-11-03 (SKIP packaged app; ADOPT shipped CSS tiers; FOLLOW-UP PWA ticket TASK-pwa-cached-shell-plus-send-queue + getMaxMemoryRatio gap §4)

AC4 Offline web: manifest + service-worker shell installs; queued sends survive offline->online and deliver in order; <800px tiers and 44px coarse-pointer targets verified on a phone viewport.

AC5 Memory budget: hardcoded 1024-token cap replaced by a context-share ratio honoring per-world token_budget; prompt assembly stays within budget on a measured long-context fixture.

Related: .tmp/research/release-1.0.0-roadmap.md
Scope note: serves Required mobile/PWA + solo-run items (thin client over /api/v1+SSE).

**Operator confirmation (2026-11-19):** the shipped `/api/v1` + SSE thin client is the 1.0.0 mobile answer; no native package. Theme 4 stays verification-only and the tracker open question is resolved.

**Caveats:** TOCTOU: outbox drain is FIFO with idempotency keys; concurrent drain single-flighted. Security: Bearer auth on every write; PWA shell caches no secrets. Authorization: outbox replays as the originating user. Parallelism: service-worker tests are isolated; no shared fixtures. Partial failure: failed send stays queued with backoff, never dropped. Rollback: PWA shell is additive; removal restores online-only. Observability: outbox depth + drain failures surfaced in UI.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Implementation note (2026-11-12, worktree theme4-pwa-caps):**

Landed — AC5 config slice: the hardcoded 1024-token caps are now the new
`prompt` config section, `prompt.loreTokenBudget` and
`prompt.memoryTokenBudget` (default 1024, clamped 128–8192; load-time
`validate()` rejects out-of-bounds, `PromptSection` clamps defensively and
section builders clamp again at consumption). Threaded via `AssembleContext.config`
into `loreSection` (`src/assistant/prompt/sections/lore.ts`) and `memorySection`
(`src/assistant/prompt/sections/memories.ts`); `MAX_LORE_TOKENS` stays exported
as the unconfigured default. Tests: `packages/core/src/config/sections/prompt.test.ts`
(defaults, clamping, env-map/json-schema/validate wiring) + config-honored
fixtures in `lore.test.ts` / `memories.test.ts`.

Still open (not started, do not half-build):
- AC4 phone-viewport verification (<800px tiers, 44px coarse-pointer targets).
  CLOSED by the 2026-12-10 re-run recorded below (3/3 pass) for the <800px
  tier leg; the 44px coarse-pointer leg is still unasserted in the browser
  (see the Acceptance Criteria section).

**Implementation note (2026-11-12, phone-viewport spec — this worktree):**

`tests/e2e/flows/browser/mobile-outbox.browser.ts` LANDED covering AC4's
phone-viewport leg; the skips described below were re-enabled 2026-11-18 and the file now has three active tests:
- Horizontal overflow at 375px + 360px: the ~1200px chat-header `.actions`
  row forced a ~900px page overflow — FIXED here (app.css ≤768px block:
  `flex-wrap` + row-gap + flex-end on `.main-header .actions`). A residual
  5px overflow remains (game-canvas/chat-container/input-area clip correctly;
  one element still 5px wide) — the test's failure dump names offenders.
  Re-enable after the TASK-mobile-surface-audit-360px pass closes the gap.
- Offline send → badge → drain delivery, and badge pending list + per-entry
  discard: blocked by the browser-level offline-failure enqueue finding on
  the outbox slice ticket (feFetch status attachment defeats
  `isOfflineClassError`); skipped with the diagnosis inline. The badge UI
  itself is landed + unit-covered (enqueue→count, drain→count, discard).
- Style-picker viewport-bounds assertion DEFERRED — component lives on the
  scripting-lite branch (d68abdb52); add one post-merge follow-up spec after
  both branches land on dev (overlap/bounds logic is already unit-tested
  there in chat-style-picker.test.ts).

Acceptance note: AC4's "queued sends survive offline→online" is verified at
the unit level (outbox-store + chat-send-offline suites) and the 44px
tap-target rule is applied on the new badge surface; the end-to-end browser
demonstration now runs: `tests/e2e/flows/browser/mobile-outbox.browser.ts` has three active tests (re-enabled 2026-11-18); the enqueue-classification bug behind the skip is fixed.

Landed since (2026-11-12, worktree theme4-pwa-caps):
- AC4 offline send outbox — the dedicated slice ticket
  `TASK-pwa-cached-shell-plus-send-queue-offline-survival-slice.md` now has
  slices 2–3 LANDED (outbox + drain; see its implementation note). The
  queued-sends-survive-offline AC is met at the unit level; the phone-viewport
  leg of AC4 remains the open item above.
- AC5 full form — per-world `token_budget` context-share ratio LANDED:
  `worlds.prompt_budget_ratio` (migration 101, real, default 1.0, validated
  bounds [0.25, 4] on world update + clamped at read) scales the clamped
  `prompt.loreTokenBudget` / `prompt.memoryTokenBudget` inside the lore and
  memories sections via `resolveSectionBudget`
  (`src/assistant/prompt/budgets.ts`). Composition decision (documented in
  `effectivePromptBudget`): SCALE-THEN-CLAMP — the global config stays the
  hard ceiling, the world ratio scales within it, and the product re-clamps
  into [128, 8192], so no ratio can collapse a section to zero tokens or
  explode one past the bounds. The pre-existing absolute
  `worlds.token_budget` lorebook column remains deliberately unwired (it is
  a different knob; wiring it is a separate decision). Tests: math edges
  (0, negative, >1, huge, non-finite, fractional flooring) in
  `packages/core/src/config/sections/prompt.test.ts`; DB-backed composition
  fixtures in `src/assistant/prompt/budgets.test.ts`.

**Implementation note (2026-12-04, worktree mobile-viewport-verify-1204):**

AC4's two residuals are closed against dev tip `6178273f502e74e48f20910d6b3e87329c17539c`:
- Phone-viewport overflow: `tests/e2e/flows/browser/mobile-outbox.browser.ts` passes 3/3 at 375x667 and 360x740 with `documentElement.scrollWidth - clientWidth <= 0` on both widths. The ~5px residue no longer reproduces at this tip, so no CSS change was needed.
- Style-picker bounds: the component and its unit test are on dev now; added one 360px-width clamp assertion in `src/frontend/alpine/chat-style-picker.test.ts` (11 pass / 0 fail).

Verification: the browser spec passed 3/3 both before and after the test change (`BROWSER_JOBS=1 E2E_SAFEGUARD=1 HTTP_PROXY= NO_PROXY='*' bun test --max-concurrency=1 ./tests/e2e/flows/browser/mobile-outbox.browser.ts`); `bun run format`, `bun run typecheck:frontend` and `bun run size:check` pass. Full check was not run in this lane.

**Re-verification (2026-12-10, worktree t1-bookkeeping-1210):** the single spec was
re-run in isolation — `E2E_SAFEGUARD=1 bun test --max-concurrency=1
./tests/e2e/flows/browser/mobile-outbox.browser.ts` → **3 pass / 0 fail**
(5 expect() calls, 30.59s). Scoped unit suites (`src/frontend/pwa/outbox-store.test.ts`,
`src/frontend/pwa/register.test.ts`, `src/frontend/pwa/sw-strategy.test.ts`,
`src/frontend/stores/connection.test.ts`, `src/assistant/prompt/budgets.test.ts`,
`src/frontend/alpine/chat-style-picker.test.ts`) → **75 pass / 0 fail** (6 files).
No code changed in this lane; only the Acceptance Criteria boxes were reconciled
against that fresh evidence. Two AC4/AC5 legs remain unproven and are left
unchecked in the Acceptance Criteria list below: the 44px coarse-pointer tap
targets at a phone viewport (the browser spec asserts overflow only) and an
assembly-level long-context budget measurement (current coverage is per-section
budget math only).

**Implementation note (2026-12-11, worktree pwa-tap-targets-1211):** the 44px
coarse-pointer leg is now browser-asserted, not just CSS-present. The spec
enables touch emulation through CDP (so `(hover: none) and (pointer: coarse)`
matches), collects every visible `a, button, input, select, textarea,
[role=button], [onclick]` in the chat shell at 375x667 and 360x740, and
requires >=44x44 on both axes. Two exception classes are documented inline:
inline prose links (WCAG 2.5.5 inline exception) and a native checkbox whose
wrapping label is itself a 44x44 target. Fixed in the app.css coarse-pointer
block: icon buttons and the hamburger were 44px tall but 12-36px wide, native
controls without a component class (setup-banner dismiss, file input, context
meter) and the skip link were 17-41px tall.

**Acceptance Criteria:**

- [x] AC4 — PWA shell shipped: manifest + service-worker offline fallback (`src/public/manifest.webmanifest`, `src/public/offline.html`, `src/frontend/pwa/sw.ts`, `src/frontend/pwa/sw-strategy.ts`, `src/frontend/pwa/register.ts`), unit-covered by `sw-strategy.test.ts` / `register.test.ts`.
- [x] AC4 — queued sends survive offline→online and deliver in order: fresh isolated browser run of `tests/e2e/flows/browser/mobile-outbox.browser.ts` passes 3/3 (offline enqueue → reconnect drain → delivery).
- [x] AC4 — <800px tiers: the chat shell renders with no horizontal overflow at 375px and 360px (same fresh run).
- [x] AC4 — 44px coarse-pointer tap targets verified on a phone viewport: `tests/e2e/flows/browser/mobile-outbox.browser.ts` audits every visible interactive element at 375x667 and 360x740 under touch emulation (`(hover: none) and (pointer: coarse)`) and requires >=44x44 on both axes, with only documented WCAG 2.5.5 inline-prose and label-wrapped native-control exceptions; the coarse-pointer gaps for icon buttons, native controls, the context meter and the skip link were fixed in `src/public/css/app.css`.
- [x] AC5 — the hardcoded 1024-token caps are replaced by a config budget plus a per-world context-share ratio (`src/assistant/prompt/budgets.ts` / `resolveSectionBudget`, `worlds.prompt_budget_ratio`), covered by `budgets.test.ts` plus the config-honored fixtures in `lore.test.ts` / `memories.test.ts`.
- [x] AC5 — prompt assembly stays within budget on a measured long-context fixture: `src/assistant/prompt-assembler-budget.test.ts` assembles a `prompt_budget_ratio = 2` world (section budget 2048) with 153 lore entries, 20 memories and 120 history messages through `PromptAssembler.assemble` (102,359 raw candidate tokens). Measured: lore 1,619/2,048, memories 1,417/2,048, total 15,867/20,000; at an 8,000-token total budget (raw history alone 12,360) the assembled prompt is 7,990 tokens after the rank-0 history trim (12,829 before it).
- [x] Tests passing — scoped suites green: browser spec 4 pass / 0 fail (9 expect() calls), unit suites 75 pass / 0 fail (6 files).
- [x] Documentation updated — `docs/guide/pwa-offline.md` covers what the service-worker shell caches and never caches, offline behaviour and the FIFO outbox with idempotency, the offline fallback page, cache reset, and troubleshooting.
