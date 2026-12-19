<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Note source mcp connectors

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-rag-context-sources

**Summary:** Read-only Obsidian/Notion adapters behind SearchProvider-like interface under src/integrations/mcp/note-sources/.
**Context:** XG-30 (2026-12-13 duplicate check); A/B resolved as standalone ticket; cross-link TASK-harness-skills-runtime.md; gate: providers + OAuth vs token.
**Acceptance Criteria:** Read-only adapters, secrets.ts creds, orphan index flag, catalog cross-link.

## Summary

Add read-only Obsidian/Notion adapters behind a SearchProvider-like interface under `src/integrations/mcp/note-sources/`, with creds via `secrets.ts`; flag the orphan index entry for cleanup. This is XG-30 from the 2026-12-13 duplicate check.

## Context

Under epic-rag-context-sources. A/B disagreement resolved by filing this as its own ticket per §2: the later catalog amendment to `TASK-harness-skills-runtime.md` must cross-link here and must not double-file note sources. Decision gate on providers and OAuth vs token recorded verbatim below.

## Acceptance Criteria

- [ ] Read-only Obsidian and Notion adapters added under `src/integrations/mcp/note-sources/`.
- [ ] Adapters implement a SearchProvider-like interface.
- [ ] Credentials via `secrets.ts`; no secrets in source.
- [ ] Orphan index entry flagged for cleanup.

## Cross-links

- `TASK-harness-skills-runtime.md` catalog amendment — cross-link only, do not double-file note sources

## Open Questions

**Caveats:** **yes** — providers, OAuth vs token; A/B disagreement resolved as a standalone ticket (file XG-30, cross-link the XG-11 catalog amendment). Hazards: read-only adapters are a trust boundary (no write capability); token/OAuth choice is operator-gated; no lock lifecycle; idempotent reads; observable via adapter fixture tests.

