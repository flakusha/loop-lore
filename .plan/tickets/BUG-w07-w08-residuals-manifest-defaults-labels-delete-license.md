<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: W07/W08 residuals — manifest defaults, world-list labels, Delete-license

**Status:** Done
**Priority:** medium
**Effort:** Small
**Caveats:** i18n, authorization, API contract

**Summary:**

Grouped residuals from the web-features W07/W08 slices, each leg a distinct
user-visible defect:

- W07: manifest-default fields are required client-side because the GET
  response exposes no defaults, so the client must invent/duplicate them.
- W08: world-list labels render untranslated in non-en locales.
- W08: the world-license UI has no Delete-license action.

**Context:**

Evidence: I frontend residuals for the unlanded `tree/web-features-1216`
(W07/W08) wave; landing/integration is tracked separately in
.tmp/intercom/FOLLOWUPS-hier-1216.md §0. Sources:
.tmp/intercom/FOLLOWUPS-hier-1216.md §3 (W07/W08 residual row),
.tmp/intercom/FOLLOWUPS-intercom-1216.md (frontend residuals).
Operator note: W07 per-plugin config-editor secret safety (PUT-replace +
`[REDACTED]` sealing) is a separate [OPERATOR] decision in hier §3 and is
NOT in scope for this ticket.

git issue: 4a5ba7b


## Resolution

W07 leg was verified shipped in `.tmp/intercom/LANE-next-wave-1217-w07.md`; W08 legs fixed on dev. Verified 2027-01-01 against dev `4d1fae759`:

- World-list labels: `5abda841b` (`fix(i18n): localize world list card labels and relative ages`) — `src/routes/views/worlds-list.ts`; all 10 `src/public/locales/*.json` carry `worlds.license.kindSpdx`; tests `worlds-list.test.ts:157,249,288`.
- Delete-license: `b5d7c1998` (`feat(worlds): allow owners to delete a world license`) — `DELETE /api/v1/worlds/:worldId/license` behind `ownerGate` (`src/routes/worlds/world-license-routes.ts:172-198`), UI confirm button `src/components/world-license-panel.html:159-169`, `src/frontend/alpine/world-license.ts:503-527`, 10 locales + docs updated.
- Tests: `world-license.test.ts`, `world-license-routes.test.ts`, `worlds-list.test.ts`, `src/worlds/license.test.ts`; targeted run green (181 pass across 9 files).

No code change required.

**Acceptance Criteria:**

- [x] W07 leg: manifest GET exposes default presence (`form[].hasDefault`)
  and the client treats such fields as optional; defaults stay single-sourced
  in the manifest and are applied by the loader merge. Verified shipped: no
  code change needed (evidence in .tmp/intercom/LANE-next-wave-1217-w07.md).
- [x] W08 leg: world-list labels are translated in all shipped locales
  (no hardcoded/untranslated label strings remain on that surface)
- [x] W08 leg: a Delete-license action exists on the world-license surface,
  owner/admin-gated like the other license mutations, with confirmation
- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated
