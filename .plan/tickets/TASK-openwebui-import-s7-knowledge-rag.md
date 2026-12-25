<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK-openwebui-import-s7-knowledge-rag: OpenWebUI knowledge/RAG re-embed (deferred)

**Status:** Not Started
**Priority:** low
**Effort:** Large
**Epic:** epic-chat-app-import
**Tags:** import, openwebui, rag, knowledge, p2, deferred
**Summary:** Inventory OpenWebUI knowledge/vector artifacts and define the deferred re-embed path; never import Chroma/HNSW vectors directly.

**Context:** Plan source: `.tmp/intercom/PLAN-openwebui-import-1218.md` (S7). Depends on S0 (reader/inventory). Sample: knowledge tables empty, but `vector_db/` has 19 `web-search-*` + 1 `user-memory-*` collections (384-dim cosine, 20846 embeddings). Embeddings are model-specific and not portable.

**Scope:**

- Inventory/report knowledge tables (`knowledge`, `knowledge_file`, `knowledge_directory`, `document`, `file` links) and `vector_db/` collections.
- Classify collections as web-search cache / user-memory / knowledge; mark all as "rebuild, not import".
- Deferred implementation path: copy source files into assets, create ingest jobs, re-chunk/re-embed with loop-lore-configured model.

**Non-goals:** No Chroma vector import; no automatic embedding run in v1; no HNSW binary segment parsing.

**Acceptance Criteria:**

- [ ] Importer report classifies vector collections (`web-search` cache vs user-memory vs knowledge) and marks all as "rebuild, not import".
- [ ] No code path reads HNSW binary segments as embeddings.
- [ ] Knowledge rows (when present) map to asset ingest + re-embed plan; web-search cache collections are skipped.
- [ ] User-memory vector collection may be used only as existence signal, not as data source.

**Sub-tasks (plan breakdown):**

git issue: 63bffd5


- [ ] S7.1 `TASK-openwebui-rag-inventory-report` - classify knowledge/vector artifacts.
- [ ] S7.2 `TASK-openwebui-rag-reembed-pipeline` (deferred) - asset ingest + re-embed.

**Risks / security notes:** Embedding cost; stale/orphan vectors; privacy in memory vectors.

**References:**

- Plan: `.tmp/intercom/PLAN-openwebui-import-1218.md` (S7)
- `src/rag/`
- `src/assets/`
