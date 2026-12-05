<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: Stale free model survives listing failure

**Status:** Done
**Priority:** high
**Effort:** Medium
**Epic:** epic-external-harness-acp

**Summary:** Prevent static or unconfirmed free listings from surviving a failed live model listing.
**Context:** Discovery degrades to static tier models with a failure reason; no free-specific confirmation exists.
**Acceptance Criteria:** See ## Acceptance Criteria below.
**Caveats:** Sibling worktree has a signed worktree-only freshness gate; not shipped.

## Context

`src/integrations/harness/model-discovery.ts:301-318` falls back to static tier models on
listing failure (reason at `:43`); `source:"static"` vs `source:"harness"` tagging lives at
`:55-82`. No free-specific confirmation exists (free lane §3.5). Sibling worktree
`tree/harness-model-auth-gates-1205` has a signed implementation
(`de7f55b23`, `model-freshness.ts`, `discoveredAt`/`probedAt`, static never fresh) —
worktree-only, **not shipped**.

Evidence: `.tmp/research/autorouting-free-models-cross-harness-1205.md` §3.4-3.5, §6 Q4;
`.tmp/research/autorouting-grading-remaining-questions-1205.md` §3a.

## Acceptance Criteria

- [ ] `source:"static"` entries never enter free admission.
- [ ] Admin shows listing failure and age.
- [ ] One successful `session/new` + `setModel` re-confirms the free listing.
- [ ] Expired confirmation demotes to unknown.

## Files likely touched

- `src/integrations/harness/model-discovery.ts`
- `src/integrations/harness/budget-prognosis.ts`
- admin harness models response/view
- targeted tests

## Verification

- Focused tests for static demotion, failed listing, re-confirmation and expiry.
- `bun run typecheck:backend`.

## Dependencies

- None gated by synthesis §5; no operator decision required (free lane §6 Q4).

## Caveats

- Do not mark shipped from the sibling worktree commit; it is not on dev.
- No DB migration in the sibling approach; keep bounded in-memory freshness unless evidence demands persistence.

## Do not build

- No live listing probe spawned for discovery; no new model tier; no vendor price scraping.

## Source

- `.tmp/research/autorouting-free-models-cross-harness-1205.md` §3.4-3.5, §6 Q4
- `.tmp/research/autorouting-grading-remaining-questions-1205.md` §3a
**Resolution:** Already fixed on dev by landings dd5d1bf26, d8fe9d18f.
