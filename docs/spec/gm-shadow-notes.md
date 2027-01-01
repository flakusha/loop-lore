<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# Actor Notes & GM Shadow Notes Specification

> **Status:** Partially implemented — per-actor notes have base CRUD only; GM whitenotes/shadow notes are chat-scoped with CRUD + prompt injection shipped (the epic's "injection pending" note is stale). Authoritative source: `src/`.

## Implemented

- **Per-actor notes** (`actor_notes`: id, actor_id, title, content, category, pinned, sort_order, timestamps) with generic CRUD + `?category=` filter, pinned-first ordering — `src/routes/actor-notes.ts` (mounted `src/routes/v1/actors-surface.ts:68`); schema `src/db/schema-manifest.ts`.
- **GM whitenotes + shadow notes** (chat-scoped by `chat_id`): tables `shadow_notes` / `whitenotes` (`src/db/schema-gm.ts`; created in `src/db/migrations/012_content_blog.ts:14-43`); chat-scoped CRUD under `/api/chats/:id/shadow-notes` and `/api/chats/:id/whitenotes` plus the shadow reveal POST `/api/chats/:id/shadow-notes/:noteId/reveal` (`src/routes/gm-notes/shared.ts:74`, `shadow.ts:52`, `whitenotes.ts:34`; mounted via `src/routes/gm-notes/index.ts:28` and `src/routes/v1/actors-surface.ts:102`). Access is gated by `checkChatSettingsAccess` (chat creator, `role_in_chat = owner`, `role_in_chat = gm`, or `admin.chat`; `src/chat/service/access.ts:201`).
- **Whitenote scope** is a declarative chat-scoped field, not cross-chat global state: `scope` enum `scene|chapter|session|world` (`src/db/enums-gm.ts:40-45`, `src/routes/gm-notes/schemas.ts:59`, defaults to `scene` in `whitenotes.ts:66`). The prompt section renders the scope label per note (`src/assistant/prompt/sections/gm-notes.ts:196-197`); the GM panel form currently always submits `scope: "scene"` (`src/frontend/alpine/gm-panel.ts:132`). Optional `messageId` anchors a whitenote to one message (`src/routes/gm-notes/schemas.ts:60-62`, FK `src/db/migrations/012_content_blog.ts:42`), validated to belong to the same chat (`src/routes/gm-notes/whitenotes.ts:49-58`), rendered with a `[message <id>]` label (`gm-notes.ts:191-197`), and deleted with the message (`src/chat/service/crud/delete.ts:52`).
- **Prompt injection (shipped)** — `gmNotesSection` renders active whitenotes (type/priority/scope, max 10) + unrevealed shadow notes (max 10) into the system prompt; expired notes (`expires_at <= now`) filtered at assembly; revealed (`status = revealed`) shadow notes excluded — `src/assistant/prompt/sections/gm-notes.ts`, registered in `src/assistant/prompt/registry.ts`, tested in `sections/gm-notes.test.ts`. Shadow notes are GM-only: the `hidden` visibility (gm_only) notes are fetched only when the chat's `gm_config.assistantRole === "gm"`; non-GM chats see only `user_visible` shadow notes (`gm-notes.ts:215-235`). Revealing a `hidden` (gm_only) note does not emit narration (`src/routes/gm-notes/shadow.ts:161-166`).
- **Shadow-note hardening columns/migrations** — `visibility` LLM-injection gate, `expires_at` TTL + `author_type`, `trigger_condition`, `revealed_to`, `content_version`/`record_hash` (`src/db/migrations/012_content_blog.ts:14-43`, `src/db/schema-gm.ts`).

## Not implemented / aspirational

- `actor_notes` TTL extension (visibility / ttl_messages / ttl_remaining / status / scope / author_type columns) — still proposed; the table has base columns only.
- Message-count TTL semantics: per-context defaults (1x1 = 10 messages, group = 5/3 turns, story = per-turn), category modifiers (combat −2, lore +5, relationships +3, reminders −3, floor 1), batch expiry sweep, expiry notifications (toast / system-message / silent).
- Unified search across notes + memories + lore (`GET /api/actors/:actorId/search`, `SearchableItemType` manifest, plugin registration) — not present.
- Dev-mode full-injected-context debug panel, message debug API, and `/api/dev/notes/trace` — not present.
- Design principles worth keeping: notes are intentional authored directives vs organic `actor_memories`; notes expire by default (TTL) with pinned as the exception; injection order world → shadow → notes → memories → history.

## Epics

- `.plan/epics/epic-gm-shadow-notes.md` — whitenote/shadow-note epic (its status line still says "prompt injection pending"; `src/assistant/prompt/sections/gm-notes.ts` + registry + tests show it shipped).
- Related: `.plan/epics/epic-chat-lifecycle-moderation.md`, `.plan/epics/epic-assistant-generation-extensions.md`.
