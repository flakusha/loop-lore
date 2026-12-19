<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: RAG Pipeline & Context Injection

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** In Progress
**Priority:** High
**Effort:** High
**Epic:** epic-rag-document-processing

## Summary

Implement RAG retrieval, context assembly, and prompt injection with citation tracking.

## Tasks

### RAG Retrieval

- [ ] Create retrieval interface (`src/rag/retrieval.ts`)
- [ ] Implement similarity search retrieval
- [ ] Add hybrid search (keyword + semantic)
- [ ] Implement reranking (cross-encoder)
- [ ] Add query intent detection
- [ ] Implement multi-query retrieval

### Context Assembly

- [ ] Create context assembler (`src/rag/context.ts`)
- [ ] Implement context window management
- [ ] Add token counting and limits
- [ ] Implement context deduplication
- [ ] Add context relevance scoring

### Prompt Injection

- [ ] Create prompt injector (`src/rag/injection.ts`)
- [ ] Implement system prompt enhancement
- [ ] Add context prefix/suffix options
- [ ] Implement template-based injection
- [ ] Add injection position control

### Citation Tracking

- [ ] Create citation tracker (`src/rag/citations.ts`)
- [ ] Implement source attribution
- [ ] Add page/section references
- [ ] Implement confidence scoring
- [ ] Add citation formatting (APA, MLA, etc.)

### RAG API

- [ ] Create RAG query API (`POST /api/rag/query`)
- [ ] Implement streaming RAG responses
- [ ] Add RAG configuration API (`GET /api/rag/config`)
- [ ] Create RAG history API (`GET /api/rag/history`)

### RAG Configuration UI

- [ ] Create RAG config UI (`src/frontend/alpine/rag.ts`)
- [ ] Add embedding model selection
- [ ] Add vector store selection
- [ ] Add retrieval settings (topK, threshold)
- [ ] Add context injection settings

## Files

- `src/rag/retrieval.ts`
- `src/rag/context.ts`
- `src/rag/injection.ts`
- `src/rag/citations.ts`
- `src/rag/api.ts`
- `src/frontend/alpine/rag.ts`

## Verification

```bash
# RAG query
curl -X POST http://localhost:3000/api/rag/query \
  -H "Content-Type: application/json" \
  -d '{"query": "What is the vacation policy?", "model": "gpt-4"}'

# Streaming RAG
curl -X POST http://localhost:3000/api/rag/query/stream \
  -H "Content-Type: application/json" \
  -d '{"query": "What is the vacation policy?", "model": "gpt-4"}'

# Get RAG config
curl http://localhost:3000/api/rag/config
```

## Delivered (2026-12-19)

End-to-end path wired in one lane: upload -> scoped retrieval -> assistant prompt context.

- **Upload API**: `POST /api/v1/rag/documents` (`src/routes/rag/index.ts`, mounted in `src/routes/v1/chats-surface.ts`). JSON body or multipart text upload; the document is stored under the caller + chat + chat-world scope after `checkChatAccess` (chat scope) or world-ownership (world scope) authorization.
- **Authorized retrieval**: `src/assistant/prompt/sections/rag-context.ts` queries `createRagService().retrieve` with the latest user message and the same scope tuple, so documents from other chats or users never enter the prompt. Registered in `src/assistant/prompt/registry.ts`.
- **Citations**: injected chunks are numbered (`[N] title (source, chunk K)`) inside a `retrieved_context` prompt section so the model can cite them.
- **Proving tests**: `src/assistant/prompt/sections/rag-context.test.ts` uploads fixture documents through the route, asserts the cited chunk appears in the assembled context, and asserts a source scoped to another chat/user is excluded (plus 401/404 authorization cases).
- **Gates**: backend typecheck (changed files clean), dprint, ESLint, size (no new oversized files), targeted suites.

Still open: user- or world-scoped documents are not surfaced inside a chat (retrieval matches the exact chat tuple); no RAG query/config/history API, no streaming RAG, no RAG UI, and no reranking/intent/multi-query configuration surface. SQLite/local retrieval only - no embeddings or vector backend was added.
