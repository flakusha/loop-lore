<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: RAG Citation Display

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Not Started
**Priority:** P2 — Medium
**Effort:** Small
**Type:** Feature Task
**Tags:** rag, frontend, ui, citations
**Epic:** epic-rag-ui

## Summary

Citation display for search results.

## Core Features

- Citation formatting
- Source highlighting
- Link to source
- Citation context

## Acceptance Criteria

- [ ] Citation formatting (APA, MLA, etc.)
- [ ] Source text highlighting
- [ ] Link to original source
- [ ] Citation context preview
- [ ] Mobile responsive
- [ ] Read endpoint under `src/routes/actor-memories` returning `{memoryId, kind: semantic | keyphrase | injected, reason, sourceRef}` from `src/memory/injection/history.ts`.
- [ ] Write endpoint lowers `importance` / updates `shareability` on `src/memory/types.ts:108-112` for a cited memory, authorized and audited.
- [ ] `citationClickThrough` wired from each rendered citation to the read endpoint; existing render AC (formatting, highlight, link, context preview, mobile) stays. This is the single RAG+creative family ticket — no separate recall inspector.

## Files to Create

- `src/frontend/rag/citation-display.ts`
- `src/frontend/rag/citation-format.ts`

## Related

- `src/memory/injection/history.ts` (injection history, reason, sourceRef)
- `src/memory/types.ts:108-112` (importance / shareability)
- `epic-rag-ui` (owner epic)
