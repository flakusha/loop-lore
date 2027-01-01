<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Next package extraction candidate research: chat, rpg, assistant

**Status:** Not Started
**Epic:** epic-monorepo-package-separation.md
**Priority:** medium
**Effort:** Medium
**Caveats:** research only — no implementation; prerequisites are P0 dev green and the tracking epic filed.

**Summary:**

**Context:**

Research lane for the next Slice-4 extraction (plan order: `@loop-lore/chat` next, then rpg, then assistant — `packages-monorepo-next-cut-2026-11-24.md:40-46`, PSH:69-72). Measure all three first:

- count `@/` and relative imports into `src/` per candidate tree (escape-count measurement)
- identify the public surface of each candidate
- check DB coupling (assistant/autonomy and rpg/battle likely lean more on `src/db` than chat)

Chat is the expected first cut: largest planned domain, most self-contained service seams, and the core-ring pattern (alias→package imports + ratchet) is proven twice (core, assets).

**Acceptance Criteria:**

- [ ] Research doc under `.tmp/research/` with measured escape counts per candidate
- [ ] Public-surface inventory per candidate
- [ ] DB-coupling assessment per candidate
- [ ] Ranked extraction order with rationale
