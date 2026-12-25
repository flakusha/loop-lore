<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Foundry vtt adapter

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-platform-integrations

**Summary:** Flag-gated read-only Foundry adapter under src/integrations/foundry/, toolset scoping, scoped-token auth, fixtures.
**Context:** XG-33 (2026-12-13 duplicate check); gate: write authority, paid books, priority vs engine SDKs.
**Acceptance Criteria:** Flag-gated adapter, toolset scoping, scoped token, fixture tests.

## Summary

Add a flag-gated read-only Foundry adapter under `src/integrations/foundry/`, with toolset scoping, scoped-token auth and fixture tests; zero VTT hits in the index today. This is XG-33 from the 2026-12-13 duplicate check.

## Context

Under epic-platform-integrations. Decision gate on write authority, paid books, and priority vs engine SDKs recorded verbatim below.

## Acceptance Criteria

- [ ] Flag-gated read-only Foundry adapter under `src/integrations/foundry/`.
- [ ] Toolset scoping; no write capability.
- [ ] Scoped-token auth.
- [ ] Fixture tests.

## Cross-links

- none (zero VTT hits in index)

## Open Questions

**Caveats:** **yes** — write authority, paid books, priority vs engine SDKs. Hazards: read-only + scoped token are authorization boundaries (default deny); paid-book content access is an operator decision; no new lock lifecycle; idempotent reads; observable via fixture tests.

