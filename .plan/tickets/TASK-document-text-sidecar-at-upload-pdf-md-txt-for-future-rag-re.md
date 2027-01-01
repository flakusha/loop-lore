<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Document text sidecar at upload (pdf/md/txt) for future RAG retrieval

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-rag-ingestion
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

2026-12-13 correction (stale premise): "retrieval later" is dropped. Extract text at upload (pdf-text-only/md/txt first, no new deps) into a document-text sidecar next to the asset; then add `chunkText(size, overlap)` + `document_chunks`, reuse `src/memory/embeddings.ts`, and wire `/rag-search`. SillyTavern Data Bank pattern: extract at ingest, store sidecar, chunk + top-K retrieve into prompt. Linked to epic-rag-ingestion (e67b3e3) and epic-rag-assets-unified-storage-and-assistant-flows; cross-link ETL + RAG-context tickets. Source: .tmp/research/ai-cheat/09-docs-svg-slides.md

**Context:**

Ingest-side RAG gap: attached documents stay opaque blobs with no text sidecar, chunks or retrieval path. Epic-rag-ingestion (e67b3e3) is the owner; cross-link the RAG-context/ETL tickets rather than duplicating them.

**Acceptance Criteria:**

- [ ] Extract text at upload into a document-text sidecar (pdf-text-only/md/txt, no new deps).
- [ ] `chunkText(size, overlap)` + `document_chunks` added with chunk-boundary tests.
- [ ] Reuse `src/memory/embeddings.ts` for embeddings; re-embed on change.
- [ ] `/rag-search` wired to the chunk store.
- [ ] Tests for chunk boundaries and re-embed.

## Cross-links

- epic-rag-ingestion (e67b3e3)
- epic-rag-assets-unified-storage-and-assistant-flows
- ETL + RAG-context tickets
