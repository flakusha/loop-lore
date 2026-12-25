<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Windows launch scripts (start.bat + start.ps1) under scripts/

**Status:** Done
**Priority:** medium
**Effort:** Small
**Epic:** epic-first-run-auto-setup
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Ship scripts/start.bat and scripts/start.ps1 that set NODE_ENV, run bun install if node_modules missing, invoke bun run start/tui, and surface the C6 port-conflict hint. Tracked launchers (not user config). Document in docs/guide/installation.md. OS: Windows only; no .bat/.ps1 exist today.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated

**Resolved:** 2026-11-27 registry-driven close: git issue 1a78a1c (registry tip: c06c77de2 Konstantin Fedotov Close issue)
