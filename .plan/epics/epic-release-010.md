<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# EPIC: Release 0.1.0

**Overview:** (see sections below)


**Status:** In Progress
**Status Note:** Gate C complete 2026-08-14; release blockers: tag + push. 2026-12-31 post-landing reconcile at dev `c23ffc3ac`: 1.0.0 scope work continues under `TASK-epic-release-1-0-0.md` (tracker status In Progress); this wave added cache-layer, harness hook/digest/transcripts/scratch/doctor, autoStart dispatch, OpenSCAD, TTS cap/voices, spoiler-free reads and ~35 TUI slash commands (`TASK-reconcile-full-1231-landing-actualization.md`). Force-finalize skipped full `bun run check` and coverage-floor gates.
**Priority:** High
**Effort:** Medium
**Type:** Release Epic
**Tags:** release, 0.1.0, gate, hardening, tag, changelog

## Summary

Consolidate the "Road to Happy 0.1.0" workstack (previously scattered across the backlog tier files — now archived in `.plan/backlog-archive.md`) into one tracked epic so a single agent can drive the release. `package.json`
already declares `version: 0.1.0`.

## Current State (verified 2026-08-15)

- **Gate C complete** ✅ — VN, chat, assistant + tool-call UI, GM panels + quest log,
  auth/access incl. world/location, gallery, **GM-guided story (P2-Da) done 2026-08-14**
  (merged to `dev`: `480434d6`, `3f85b74b`, `4b0dd146`).
- `bun run check` gate **green** (2026-08-14) — lint-ts closed (0 errors; warnings tracked);
  size-strict closed 2026-08-12.
- e2e browser suite **stable** (2026-08-14) — auth redirect-loop was timing flake, fixed.
- `dev` ahead of `origin/dev` (unreleased: Gate C + item-systems + 7 wired RPG services +
  GM-guided story + docs reconciliation + memory-selection UI + C1 panel).
- **Release artifacts**: `docs/meta/release-process.md` + `CHANGELOG.md` ✅ (2026-08-15);
  **tag `0.1.0` (bare, no `v` prefix) deliberately NOT created — post-testing human decision**; **push pending
  (pre-push hook blocks agent — human)**.

## Tickets

| Ticket | Scope | Status |
|--------|-------|--------|
| `TASK-PLAN-LINT-TS-DEBT.md` | Warning remediation → `check` lint gate | ✅ closed 2026-08-14 (`lint-ts-debt` worktree) |
| `TASK-PLAN-E2E-STABILIZATION.md` | Auth redirect-loop + page-load timeouts | ✅ closed 2026-08-14 (`e2e-stabilization` worktree) |
| `TASK-BROWSER-E2E-COVERAGE-EXPANSION-PLAYWRIGHT-INTEGRATION.md` | Playwright coverage growth (Gate C features: tool-call blocks, GM panels, quest log) | 🟡 open |
| `TASK-PLAN-RELEASE-V010.md` | `docs/meta/release-process.md` ✅, changelog/release notes ✅ | 🟡 tag 0.1.0 deferred — post-testing human decision |
| `TASK-PLAN-SIZE-STRICT-DEBT.md` | Size-strict promotion AC | ✅ closed 2026-08-12 |
| `TASK-docs-reconcile-implementation.md` | Docs/API-reference vs `src/` audit (release-facing docs) | ✅ closed — ticket file and index both read Done |

## Pre-release gate (land-order, mirrors `.plan/backlog-archive.md` § open.md rows W1–W4)

1. W4 — SSE refactor committed ✅ (`082c20cf`)
2. W1 — `rpg-wire-routes` merged ✅ (2026-08-14)
3. W2 — `docs-reconcile` merged ✅ (2026-08-14)
4. W3 — push `dev` → `origin/dev` ⏳ **HUMAN** (pre-push hook blocks agent)

## Gate C remainder (must land before "happy" is true)

- ~~`TASK-gm-guided-story-creation.md`~~ — ✅ done 2026-08-14 (P2-Da); Gate C complete

## Hardening (non-blocking before tag)

- ~~AUX M6 telemetry~~ ✅ done 2026-08-18 (`F3` in `.plan/backlog-archive.md` § open.md)
- World timeline §5.3/§5.4 (cluster B)
- Frontend gaps: ~~music linking~~ (shipped — `src/routes/music-links.ts` + chat music-links panel), ~~party join/leave~~ (shipped — `src/chat/service/party.ts` + `src/routes/chats/participants.ts`), ~~creation wizards~~ (shipped — `src/frontend/alpine/creation-wizard.ts`, `world-create-wizard.ts`, `components/chat/wizard-panel.html`), unified GM↔assistant view, avatar-gallery visibility inheritance

## Definition of Done

- `bun run check` gate green ✅ (2026-08-14)
- e2e suite stable ✅ (2026-08-14)
- Gate C fully green ✅ (2026-08-14)
- Signed tag `0.1.0` + changelog + release notes — changelog ✅; **tag = post-testing human decision, not agent scope**
- `dev` pushed to `origin/dev` ⏳ HUMAN
