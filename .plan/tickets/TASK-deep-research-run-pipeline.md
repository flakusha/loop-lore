<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Deep research run pipeline

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-rag-evaluation-observability

**Summary:** Add src/rag/research/ state machine reusing quarantine + XG-13 ingest + /rag-ask synthesis, research_runs table, AUX tool behind quota.
**Context:** XG-20 (2026-12-13 duplicate check); gate: network trust tier, per-run cost cap, retention.
**Acceptance Criteria:** State machine, research_runs migration, /rag-ask reuse, quota-gated AUX tool.

## Summary

Add a `src/rag/research/` state machine reusing quarantine, XG-13 ingest and `/rag-ask` synthesis, with a `research_runs` table and an AUX tool behind quota. This is XG-20 from the 2026-12-13 duplicate check.

## Context

Under epic-rag-evaluation-observability (or epic-rag-assets-unified-storage-and-assistant-flows). Reuses the XG-13 document-text ingest path; decision gate on network trust tier, per-run cost cap and retention recorded verbatim below.

## Acceptance Criteria

- [ ] `src/rag/research/` state machine added, reusing quarantine and XG-13 ingest.
- [ ] `/rag-ask` synthesis reused for run results.
- [ ] `research_runs` table added via migration.
- [ ] AUX research tool exposed behind quota.

## Cross-links

- reuses quarantine + XG-13 ingest + `/rag-ask` synthesis

## Open Questions

**Caveats:** **yes** — network trust tier, per-run cost cap, retention. Hazards: network access is a trust boundary (default deny); per-run cost cap must fail closed; retention-bounded run records; state transitions are idempotent on retry; observable via research_runs state.

