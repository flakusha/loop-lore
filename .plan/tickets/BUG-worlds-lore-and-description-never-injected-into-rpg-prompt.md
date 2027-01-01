<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: worlds lore and description never injected into RPG prompt

**Status:** Done
**Priority:** high
**Effort:** Small

**Summary:** worlds.lore/description never reach the RPG prompt.
**Context:** lore-load selects only rules/scan_depth/token_budget from worlds (lore-load.ts:192); story-context loads location only. Evidence: .tmp/research/rpg-gap-world-notes-2026-12-20.md gap 1.1 (blocks play). Lane A blocksplay-A implements: select lore+description, admit as budgeted constant entry reserving token budget before selective admission.
**Acceptance Criteria:** world bible text appears in lore section; section stays within budget; targeted lore tests pass.
**Caveats:** TOCTOU none; security: world text is author_trusted same as lore entries; parallelism: none; partial failure: missing world row yields empty bible; rollback: revert loader change; stale state: none; data races: none; idempotency: read-only load; observability: lore trace unchanged for entries.

## Resolution (2027-01-01)

AC satisfied on the current tree; landed in commit `149122a0e` (feat(worlds): inject world bible + directive, shadow visibility).

- Loader selects the bible fields: `src/assistant/prompt/sections/lore-load.ts:191-200` selects `description` and `lore` alongside `rules`/`scan_depth`/`token_budget` for the chat world (loaded shape `:201-209`).
- Budgeted injection: `src/assistant/prompt/sections/lore.ts:287-296` joins description/lore into `bibleText` and estimates `bibleTokens`; `:301-304` reserves those tokens before selective entry admission (`entryBudget = max(0, maxTokens - timelineTokens - bibleTokens)`); `:377` prepends `bibleText` to the lore section parts. The bible stays pinned and is never dropped by the budget pass.
- Tests: `src/assistant/prompt/sections/lore.test.ts:146-169` pins world bible injection and budget reservation (bible present, competitor entry loses the budget pass); the existing audience-gate test at `:120-144` stays green.

## Addendum (2027-01-01, lane B residual)

The Done resolution above covers the default prompt-assembler path (`149122a0e`). Lane B traced the template-bound RPG path and found the residual gap: the `preset-story-gm` template omitted the lore section entirely, so template-bound RPG chats never received world description/lore. Fixed by wiring the existing lore builder into that template (`src/assistant/prompt/presets.ts:66`), with a seeded end-to-end test (`template-render.test.ts:318`). Evidence: `.tmp/intercom/FIXED-beyond-0101-B-rpg-world-lore.md`. Status stays Done.
