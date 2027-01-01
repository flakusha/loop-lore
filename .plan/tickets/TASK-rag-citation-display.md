<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: RAG Citation Display

**Status:** Done
**Priority:** P2 — Medium
**Effort:** Small
**Type:** Feature Task
**Tags:** rag, frontend, ui, citations
**Epic:** epic-rag-ui
**Updated:** 2026-12-31
**Branch:** next-1230aa
**Caveats:** No memory-panel per-reply citation UI; no `citationClickThrough` telemetry sink; legacy inject rows use fallback metadata (`injected` unless explicit citation/keyphrase metadata).

**Summary:** RAG result citation display (formatting, query-highlight segments, safe source links, context preview, responsive layout) plus actor-memory citation history read and feedback write endpoints.
**Context:** Implements `epic-rag-ui`; landed on dev in `703dec259` (`feat(rag): add citation history API and result citations`), `becf226e8` (plan reconciliation) and `c437c0f3f` (generated schema-fuzz test regeneration).
**Acceptance Criteria:** See checklist below.

## Summary

Citation display for search results, wired into RAG hit views, plus the actor-memory citation history and feedback API needed by citation display and recall.

## Core Features

- Citation formatting
- Source highlighting
- Link to source
- Citation context
- Actor-memory citation history read/feedback API

## Acceptance Criteria

- [x] Citation formatting: `formatCitation` renders numbered `[n] Title — sourceKind/sourceId` citations with safe fallbacks (`src/frontend/alpine/rag-citation.ts`).
- [x] Source text highlighting: `highlightSegments` emits plain-text hit spans with escaped query tokens, case-insensitive matching, bounded tokens/text, and preserved unfiltered tail.
- [x] Link to original source: `sourceHref`/`citationHref` allow only safe absolute http(s) URLs and reject protocol-relative/javascript/data/control-character targets; hit templates render conditional links with runtime `_blank`/`noopener noreferrer` attributes.
- [x] Citation context preview: `contextPreview` returns a bounded window around the first query match with ellipsis truncation, used by citation state and views.
- [x] Mobile responsive: RAG hit citation rows use wrapping flex layout and `overflow-wrap: anywhere`/`min-width: 0` in `src/views/rag.html`.
- [x] Read endpoint: `GET ${prefix}/actors/:actorId/memories/citations?chatId=...` (optional `turnNumber`, `limit` 1..200) in `src/routes/actor-memories-citations.ts`, mounted before `createEntityRoutes`; returns `{ citations: [{ memoryId, kind: "semantic" | "keyphrase" | "injected", reason, sourceRef }] }` via `loadMemoryCitations` in `src/memory/injection/history.ts`, with auth/ownership/chat-access checks and `message:<id>`/`chat:<id>` source refs.
- [x] Write endpoint: `POST ${prefix}/actors/:actorId/memories/:entityId/citation-feedback` lowers `actor_memories.importance` (floor 0) with `deprioritize: true` and merges `shareability` (`shareProbability` 0..1, trusted/blocked actor IDs); enforces auth/ownership/world-memory guard, audits once on change, and skips audit on no-op. `MemoryEntry` importance/shareability types are at `src/memory/types.ts:90,118-119` (stale `:108-112` reference corrected).
- [x] Click-through: each rendered RAG hit exposes its source link and the existing `rag.detail` action dispatches `rag-document-selected`; `rag-document-detail` fetches scoped `GET /api/v1/rag/documents/:id`. No `citationClickThrough` telemetry sink and no memory-panel per-reply citation UI are included (out of minimal scope; recorded in Caveats/Resolution).

## Files to Create

- `src/frontend/alpine/rag-citation.ts` (formatting, highlighting, context preview, safe href, citation state)
- Related wiring: `src/frontend/alpine/rag.ts`, `rag-retrieve-preview.ts`, `rag-query-stream.ts`, `types-rag.ts`, `src/views/rag.html`
- Backend citation history/API: `src/memory/injection/history.ts`, `src/routes/actor-memories-citations.ts`, `src/routes/actor-memories.ts`
- Prompt audit metadata: `src/assistant/prompt/sections/memories.ts`, `src/assistant/prompt/sections/memories-keyphrase.ts`

## API Contract

- `GET ${prefix}/actors/:actorId/memories/citations?chatId=<chatId>[&turnNumber=<n>][&limit=<1..200>]` — readable by actor owner/admin with chat access; returns `{ citations: [{ memoryId, kind, reason, sourceRef }] }` (`sourceRef` is `message:<id>`, `chat:<id>`, or `null`). Legacy inject rows lacking `details.citations` fall back to `injected` or keyphrase metadata unless explicit citation metadata exists.
- `POST ${prefix}/actors/:actorId/memories/:entityId/citation-feedback` — body `{ deprioritize?: boolean, shareability?: { shareProbability?, trustedActorIds?, blockedActorIds? } }`; lowers importance by 1 (floor 0), merges shareability, returns `{ memoryId, importance, shareability }`; authorized and audited once on actual change; no-op responses do not audit.

## Resolution

- Landed on dev: `703dec2597772270b1927f40272054b51529a011` (`feat(rag): add citation history API and result citations`), 19 files; plan reconciliation `becf226e8`; fuzz test regeneration `c437c0f3f`.
- Evidence: `.tmp/intercom/FIXED-next-1230aa.md` and `.tmp/intercom/FIXED-next-1230aa-plan.md`.
- Targeted verification: 72 backend tests pass / 0 fail (8 files), 56 frontend tests pass / 0 fail (5 files); `typecheck:backend` and `typecheck:frontend` PASS; `size:check` PASS; `test:gaps` PASS (1265 gaps, 1284 baselined); scoped dprint/eslint/markuplint PASS.
- Residuals: no memory-panel per-reply citation UI; no `citationClickThrough` telemetry sink; legacy inject rows use fallback metadata (`injected` unless explicit metadata/keyphrase flag).

## Related

- `src/memory/injection/history.ts` (citation history loader, kind/reason/sourceRef)
- `src/routes/actor-memories-citations.ts` (read/feedback endpoints)
- `src/memory/types.ts:90,118-119` (`MemoryEntry.importance` / `MemoryEntry.shareability`; persisted columns on `actor_memories`)
- `epic-rag-ui` (owner epic)
