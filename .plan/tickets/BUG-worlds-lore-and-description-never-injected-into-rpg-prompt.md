<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: worlds lore and description never injected into RPG prompt

**Status:** In Progress
**Priority:** high
**Effort:** Small

**Summary:** worlds.lore/description never reach the RPG prompt.
**Context:** lore-load selects only rules/scan_depth/token_budget from worlds (lore-load.ts:192); story-context loads location only. Evidence: .tmp/research/rpg-gap-world-notes-2026-12-20.md gap 1.1 (blocks play). Lane A blocksplay-A implements: select lore+description, admit as budgeted constant entry reserving token budget before selective admission.
**Acceptance Criteria:** world bible text appears in lore section; section stays within budget; targeted lore tests pass.
**Caveats:** TOCTOU none; security: world text is author_trusted same as lore entries; parallelism: none; partial failure: missing world row yields empty bible; rollback: revert loader change; stale state: none; data races: none; idempotency: read-only load; observability: lore trace unchanged for entries.
