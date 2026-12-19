<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: W07/W08 residuals — manifest defaults, world-list labels, Delete-license

**Status:** Not Started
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


**Acceptance Criteria:**

- [x] W07 leg: manifest GET exposes default presence (`form[].hasDefault`)
  and the client treats such fields as optional; defaults stay single-sourced
  in the manifest and are applied by the loader merge. Verified shipped: no
  code change needed (evidence in .tmp/intercom/LANE-next-wave-1217-w07.md).
- [ ] W08 leg: world-list labels are translated in all shipped locales
  (no hardcoded/untranslated label strings remain on that surface)
- [ ] W08 leg: a Delete-license action exists on the world-license surface,
  owner/admin-gated like the other license mutations, with confirmation
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated
