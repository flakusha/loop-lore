<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness status section and deeplink in web Assistant

**Status:** Not Started

**Status Note:** 2026-12-14 — status-card deep-link AC built in worktree harness-lolo-p1p2-1214 (commit 67306c7e5, admin-gated link at src/components/chat/assistant-panel.html). Status NOT flipped: the full-check AC remains unticked (no full bun run check run in that lane; targeted frontend suites only).

**Priority:** Medium

**Effort:** Medium

**Epic:** epic-harness-integration

**Caveats:** authorization: status reads stay admin-gated like the harness routes (`src/routes/harness/index.ts:harnessRoutes:121`); the chat-side queue enqueue (HWA-3) is out of scope pending the operator auth decision; partial failure: section omitted when the harness integration is disabled (503-inert pattern).

**Summary:**

Surface harness state where users already are: a status section in the web Assistant tab (HWA-1) with a deep-link into the admin harness surface (HWA-2). Second priority behind the TUI per operator direction.

**Context:**

Audit `.tmp/research/harness-omp-to-lolo-migration-2026-12-12.md` (§1 web row, §3.10): admin harness UI exists (`src/frontend/alpine/admin-harness-*.ts`), chat surface has only the `/harness` command (`src/assistant/commands/harness-turn.ts:registerCommand("harness"):151`); no harness status section or deep-link in the Assistant tab per `.tmp/intercom/HARNESS-WEB-ASSISTANT-2026-12-11.md:25-28`. Dedup: branch `harness-web-assistant-1211` was reported BLOCKED at landing (coverage), not landed on dev — verify current dev before building (see FIXED-remaining-wts-1212 note in PROGRESS).

**Acceptance Criteria:**

- [ ] Assistant tab shows harness status (queue depth, last run verdict) from existing admin-gated routes; hidden/503-inert when disabled.
- [x] Deep-link from the section to the matching admin harness pane.
- [ ] No new backend routes; no chat-side enqueue (HWA-3 stays operator-gated).

git issue: 6e72129

- [ ] Frontend tests for render + disabled states; coverage floor held. `bun run check` green.

## Related Files

- `src/assistant/commands/harness-turn.ts:151`, `src/routes/harness/index.ts:121`
- `src/frontend/alpine/admin-harness-*.ts` (existing panes to link)

**Related:** `.tmp/intercom/HARNESS-WEB-ASSISTANT-2026-12-11.md` (HWA-1/HWA-2), `.tmp/research/harness-omp-to-lolo-migration-2026-12-12.md` (§3.10)
