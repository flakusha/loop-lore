<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: State-folder retention/TTL policy per scope

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-state-folder-db-maintenance
**Tags:** state-dir, retention, ttl, maintenance

**Summary:** Define and enforce a retention/TTL policy for each state-folder scope — window, session, sprint, project — with a config knob and a sweep per scope.

**Context:** The state folder accumulates window scratch, session artifacts, sprint outputs, and project-level snapshots with no per-scope ownership. The chat archive already sets the precedent (configurable `archive_retention_days`, daily GC sweep); the orphan-spill sweeper holds a 24h default TTL. This ticket extends that pattern to the four state-folder scopes so each has a documented lifetime and an enforcing sweep. Short-lived scopes (window) get short TTLs; project scope is retained longest and pruned only by explicit budget pressure.

**Acceptance Criteria:**

- [ ] Retention/TTL documented per scope: window, session, sprint, project, each with a default and a config knob.
- [ ] A sweep enforces each scope (age floor plus liveness check; never deletes in-flight spill or backup artifacts).
- [ ] Unit tests assert config-driven cutoffs and the default TTL per scope.
- [ ] Documentation updated (state/instance guide).

**Caveats:** Sweeps must respect the single writer (no lock contention; back off on busy). Project scope is never auto-purged without an explicit operator opt-in; only window/session/sprint sweep by default.


git issue: f381fd1
