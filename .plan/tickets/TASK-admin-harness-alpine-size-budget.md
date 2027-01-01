<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: admin harness alpine size budget

**Type:** TASK
**Status:** Not Started
**Priority:** P2
**Effort:** Small
**Tags:** harness, web, frontend, size
**Caveats:** Do not raise `size-allow`; make the split rule explicit in the module header.

**Summary:** `src/frontend/alpine/admin-harness.ts` is at its ~440 code-line budget; further harness state must go into `admin-harness-settings.ts` or a new slice module.

**Context:** The module header sets `size-allow: 440`; `tallyLines` reports 437 code lines and 22 comment lines against that ceiling. The header only states “State + fetch only; the row shaping lives in `./admin-harness-rows`”, leaving the growth rule undefined. Document that further harness state goes into `admin-harness-settings.ts` or a new slice module (or split the module if needed) and keep the strict size check green without increasing the allowance.

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] Document the split rule in the module header (or split if needed), with `bun run scripts/check-file-size.ts --strict` green.
- [ ] Do not bump `size-allow`; changes keep `admin-harness.ts` at or below the existing budget.

## Evidence

- `src/frontend/alpine/admin-harness.ts:4` — `// size-allow: 440`; actual tally on f544754 is 437 code / 22 comment lines.
- `src/frontend/alpine/admin-harness.ts:5-15` — module header documents only row-shaping ownership, not the split rule.