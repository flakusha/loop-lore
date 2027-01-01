<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Panel error alert roles and install prereqs

**Status:** Done
**Priority:** medium
**Effort:** Small
**Epic:** epic-route-error-boundaries-1228p.md
**Tags:** accessibility, frontend, docs, installation
**Caveats:** markuplint reports 14 pre-existing warnings across touched HTML; loadRankingOverrides raw parse messages now show localized fallback; Blender/Python discovery stays fail-soft; ticket-index sync deferred to post-merge

**Summary:**
Add `role="alert"` to six admin/world/character error nodes, replace the raw
`error.message` ranking-overrides load leak with the localized fallback, and
document optional `python3` and `blender` (4.5.15) system-tool prerequisites
with OS install rows.

**Context:**
Plan slices F1 and D1 from `.tmp/intercom/PLAN-next-cycle-1228p.md`.
Error banners lacked live-region roles so screen readers never announced
loader/action failures, and `ranking.ts` displayed raw network error text
despite a localized fallback. Installation prerequisites listed PDF/OCR and
`ast-grep` but omitted Python 3 and Blender, both probed at runtime by the
Python bridge and local Blender backend. Ticket-index reconciliation is
deferred to post-merge (linked worktree; no `giwt sync` run).

**Acceptance Criteria:**

- [x] `role="alert"` on error nodes in `models-panel.html`,
      `edges-panel.html`, `traits-panel.html`, `world-license-panel.html`,
      `zones-panel.html` and `world-detail.html`
- [x] `loadRankingOverrides` uses `getThrownErrorMessage` with the localized
      `admin.modelsPanel.loadFailed` fallback (matching `saveRankingOverrides`)
- [x] Ranking tests updated to the localized fallback
- [x] `docs/guide/installation.md` documents optional `python3` and
      `blender` (4.5.15) system-tool prerequisites and OS install rows
- [x] Zero locale JSON edits
- [x] Targeted tests, template preflight, frontend typecheck, md:lint, dprint
      and eslint green

## Resolution

Shipped in `069e18e40a1034943dee5718c80aab99105d8564`
(`fix(a11y): announce panel errors; document python and blender prereqs`).
Root cause: missing `role="alert"` live regions on panel error banners,
raw-message leak on ranking-overrides load failure, and undocumented runtime
discovery prerequisites for Python and Blender. Fixed across the six panel
templates, `ranking.ts` and `docs/guide/installation.md`.

Verification (from `.tmp/intercom/FIXED-next-cycle-1228p-L5-a11y-docs.md`):
`bun test --isolate` across ranking, actor-traits and world-license suites →
58 pass / 0 fail across 3 files; `bun run check:templates` passed (25 physical
views); `bun run typecheck:frontend` passed; `bun run md:lint` → 0 issues in 0
files (5438 files linted); markuplint exit 0 with 14 pre-existing warnings;
dprint and eslint clean; zero locale edits. Evidence:
`.tmp/intercom/FIXED-next-cycle-1228p-L5-a11y-docs.md`. Ticket-index sync
deferred to post-merge.