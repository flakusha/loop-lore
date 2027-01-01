<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

> High-level notes — may drift from implementation. Authoritative source is `src/` and AGENTS.md.

# Assets System

Status: core implemented (upload, linking, serving, visibility, sharing, signed URLs); platform extensions (dedup, renditions, GC) not started.

## Implemented

- Service — `src/assets/` + `src/assets/service/`: create/read/delete, polymorphic links, type detection, validation, file storage, thumbnails, transforms, upload encryption, tagging (`tags*.ts`), metadata extraction (`metadata.ts`), PNG text chunks (`png-text-chunk.ts`), matting routes (`matting-routes.ts`), HTTP serving (`controller.ts`, `serve-handlers.ts`, `serve-raw.ts`).
- Tables — `assets` + `asset_links` (polymorphic `entity_type`/`entity_id`/`label`) and `asset_shares` (indexed) in `src/db/migrations/001_core.ts`.
- Visibility & sharing — `private|shared|public` visibility plus per-actor share records (`src/assets/service/shares.ts`); links and shares are independent (link = where an asset belongs, share = who can see it).
- Signed URLs — `src/assets/signed-url.ts`: HMAC-SHA256 over `action:assetId:expiresAt:ownerId`, plus an authorization epoch binding visibility, encryption tier and share set; default 900s expiry capped at 3600s, constant-time verify; actions raw/download/thumb/compressed/matted. A token stops verifying when the asset is deleted, re-owned, re-scoped or re-shared; legacy minters that bind no epoch stay owner-bound and TTL-bounded.
- Storage — local UUID-derived paths (`data/assets/raw/<2-char-prefix>/`, `variant-path.ts`); limits via `config.assets.maxFileSize` and the MIME allowlist in `src/assets/service/validate.ts` (no `ASSET_MAX_*`/`ASSET_ALLOWED_*` env vars exist).
- Media & labels — images JPEG/PNG/WebP/AVIF, audio Ogg/Opus/MP3/FLAC, video WebM/MP4; documented labels: avatar, portrait, bgm, scene, attachment, lore_image, voice_sample.

## RAG retrieval scope

RAG documents (`src/rag/`, migration `052_rag_chunks`) carry nullable `scope_user_id`/`scope_world_id`/`scope_chat_id` plus a `visibility` tier. Retrieval (`buildRetrieveScopeClause`, `src/rag/retrieve/types.ts`) is NULL-tolerant AND: a provided dimension matches on equality or NULL, so world-scoped docs surface in prompts scoped by user+world+chat, while another tenant stamped dimension excludes. Chat scope is the sharing boundary (any chat participant, R2-1); `public` docs match instance-wide, still ANDed with the world dimension when provided (R2-2). Empty scope is default-deny. Retrieved chunks enter prompts wrapped as untrusted data (`wrapUntrusted`, source `rag.retrieved_chunks`) with forged closers neutralized. `GET /api/v1/rag/documents/:id` gates chat-scoped docs on chat access, world-scoped docs on world access plus the list's user/visibility rule (another user's private user-stamped world doc returns 404 even to world members; `public` world docs stay readable), scope-less user-stamped docs on their owner, and scope-less `public` docs for any authenticated caller (scope-less private docs return 404). The upload-route chunk budget and producer wiring beyond manual upload are later slices (F4/F5).

## Not implemented / aspirational

- Asset versioning (`asset_versions` table, update flow, version selector UI) — design sketch only, no code.
- Bulk share (share with a whole chat/world participant list).
- Platform batches B1–B6 of the capabilities epic: BLAKE3 dedup, `asset_renditions`/LQIP, EXIF strip, albums, orphan GC, storage budgets, backlinks API, pHash, VLM captions, RAG ingestion.
- Asset↔RAG unification: document objects, decomposers, hybrid search, gallery decomposition view.

## Epics

- `.plan/epics/epic-asset-platform-capabilities.md` — asset platform substrate; owner for the gaps above (contains the `src/assets/` current-state audit).
- `.plan/epics/epic-rag-assets-unified-storage-and-assistant-flows.md` — asset↔RAG bridge (decomposition, model roles, assistant flows).

Static-serving security requirements stand (UUID validation, `..` rejection, path containment, no symlink escape) — verify against the serve layer when touching it.
