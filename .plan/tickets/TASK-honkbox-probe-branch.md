<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Honkbox probe branch

**Status:** Done
**Priority:** low
**Effort:** Small
**Epic:** epic-platform-integrations
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

probes.ts has no honkbox branch: type honkbox falls through to the sd-cpp path and probes GET slash on the honkbox base URL, which only works via the UI fallback. Scope: add a honkbox probe branch checking health or capabilities so configured honkbox backends probe honestly instead of inheriting sd-cpp semantics. Acceptance: type honkbox probes health or capabilities, never the sd-cpp slash path; tests passing; docs updated.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated

## Resolution (2026-12-18, HK2 stale-premise closure)

Verified shipped on dev: `probes.ts` has an explicit honkbox branch
(`src/services/server-external-manager/probes.ts:95-97`, noting the `/`
UI fallback) instead of falling through to the sd-cpp slash probe. Source:
consolidated plan HK2 / do-not-refile list.
