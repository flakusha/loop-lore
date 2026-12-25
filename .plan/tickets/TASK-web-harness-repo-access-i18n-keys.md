<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: web harness repo access i18n keys

**Type:** TASK
**Status:** Not Started
**Priority:** P2
**Effort:** Small
**Tags:** harness, web, i18n
**Caveats:** Either add the four dedicated keys across all ten locales or record the decision to keep generic keys; no hardcoded English either way.

**Summary:** Repo-access toggle and confirm modal reuse generic keys while the dedicated `harness.repoAccess` keys are absent from every locale.

**Context:** The repo-access block and modal use `common.enable` / `common.disable` / `modals.areYouSure` instead of the dedicated `harness.repoAccess.toggle.enable`, `harness.repoAccess.toggle.disable`, `harness.repoAccess.confirm.title`, and `harness.repoAccess.confirm.body` keys. The `harness.repoAccess` locale block contains only `status` and `approvals`; resolve by adding all four keys with all locales in sync and `bun run i18n:keys` green, or record the decision to keep the generic keys.

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] Add `harness.repoAccess.toggle.enable`, `harness.repoAccess.toggle.disable`, `harness.repoAccess.confirm.title`, and `harness.repoAccess.confirm.body` across all locales with `i18n:keys` green, or record the decision to keep `common.enable`/`common.disable`/`modals.areYouSure`.
- [ ] No hardcoded English in `admin-harness-panel.html` or `admin-harness-settings.ts`; locale key check stays green.

## Evidence

- `src/components/harness/admin-harness-panel.html:283` — toggle uses `common.enable`/`common.disable`.
- `src/components/harness/admin-harness-panel.html:514-536` — confirm modal uses `common.enable`/`common.disable`, `modals.areYouSure`, and `modals.thisCannotBeUndone`.
- `src/public/locales/en.json:3144-3147` — `harness.repoAccess` defines only `status` and `approvals`.
- `src/public/locales/*.json` — all ten locales define only `approvals,status` under `harness.repoAccess`.