<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# EPIC: Chat Rich Engagement (draft for new worktree)

**Effort:** Medium
**Type:** epic
**Overview:** (see sections below)


**Status:** Done
**Status Note:** 2026-12-26 reconcile: all four scope items shipped and live on dev (see Why); every bound ticket is Done. Re-verified against dev @af2cc666a.
**Priority:** Medium — messenger/AI parity gap
**Tags:** chat, polls, link-preview, voice-notes, ai-utilities

## Why

All four scope items shipped (verified 2026-12-26; the previous grep-clean premise was false): polls/votes (`src/chat/service/polls.ts`, `/poll` command `src/assistant/commands/poll.ts`, participant write gates via nw1226a `2952d6427`), link unfurl (`src/chat/service/link-previews.ts`, mig072 `link_previews`, participant-gated), voice notes (`src/frontend/alpine/chat-voice-notes.ts`, `src/routes/voice-notes.ts`), and AI utilities incl. selection translate (`src/routes/messages/ai-action.ts`; `TASK-ai-message-utilities` Resolution 2026-10-22). Bound tickets `TASK-message-polls-votes`, `TASK-link-previews-unfurl`, `TASK-voice-notes-playback`, `TASK-ai-message-utilities`, `TASK-poll-command-for-group-chat` are all Done.
AI message utilities (summarize/translate/explain) are spec'd P2 in
`docs/frontend/chat/message-actions.md`; translate is LLM-first wired
(BUG-assistant-improve-translate-rewrite-never-call-llm is **Done** —
verified 2026-09-07: all three translate/rewrite commands resolve the
provider + injectable `complete` seam, local heuristics are a documented
fallback only), and the chat-first persisted consumer is planned under
epic-output-control-transforms (FEAT-message-translations-chat-first).
No overlap with
active worktrees or existing TASK-chat-feature-* (closest is
TASK-chat-feature-chat-artifacts / scene-art-generation — media creation,
not message engagement).

## Scope

- Native polls/votes in-chat (single/multi, close, RPG party-vote reuse).
- Generic link previews (OpenGraph unfurl; music-links stays specialized).
- Voice notes (record/upload/playback; reuse asset pipeline).
- AI utilities on selection: translate / summarize / explain (LLM-wired).

## Non-goals

- Scene-art generation, artifacts system (existing tickets).
- TTS/STT provider work (epic-audio-video-sound).
- Group-chat turn orchestration (TASK-group-chat-turn-orchestration).

## Tickets

- `TASK-poll-command-for-group-chat.md` — /poll slash surface for group polls once 071_message_polls lands (open, 2026-10-23 attachment batch)

- TASK-message-polls-votes.md
- TASK-link-previews-unfurl.md
- TASK-voice-notes-playback.md
- TASK-ai-message-utilities.md

## Anchors

- `src/db/migrations/parts/006_chat.ts` — message_reactions pattern for polls.
- `src/chat/music-links/url.ts` — URL extraction pattern (do not generalize it).
- `src/assets/` — voice-note storage seam.
- `src/assistant/` + `src/aux-pipeline/` — AI utility LLM seam.
- `docs/frontend/chat/message-actions.md` — P2 action contract.

## Acceptance

- Poll vote round-trip without full re-render; preview cached, XSS-safe;
  voice note plays inline; translate/summarize hit LLM (no stub).
