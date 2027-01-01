<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK-2026-openwebui-sse-reconnect-replay: SSE Reconnect with Last-Event-ID Sequence Replay

**Status:** Done
**Priority:** medium
**Effort:** Small
**Epic:** epic-openwebui-parity
**Tags:** frontend, streaming
**Summary:** Persist the last SSE sequence number per chat in `sessionStorage` and on `EventSource` error/close reconnect with the `Last-Event-ID` header so the server replays buffered events via `StreamBuffer.replay(fromSeq)`. Reconcile `isGenerating` against the server's `/api/generation/status/:chatId` rather than a stale local flag.

**Context:** The server already accepts `Last-Event-ID` and replays buffered events: `src/generation/generation-routes/stream.ts:47` parses the header into a `fromSeq` and the underlying `src/generation/stream-buffer.ts` provides the replay API. The frontend opens a vanilla `EventSource` via `connectGenerationSSE` in `src/frontend/alpine/chat-types/core.ts` without state continuity; a transient network blip drops buffered tokens and confuses the `isGenerating` toggle. Open-webui's resilient reconnect pattern is in `open-webui/src/lib/components/chat/Messages/structuredOutput.ts:515–553` (event accumulation with persisted cursors) and the Chat.svelte SSE reconnect path.

Loop-lore adopts the same approach in its Alpine + htmx stack: persist sequence cursors client-side, send the `Last-Event-ID` header on reconnection, and verify state against a small REST probe.

**Acceptance Criteria:**

- [ ] `connectGenerationSSE` writes a per-chat `lastSeq` to `sessionStorage` after each successfully parsed SSE message.
- [ ] On `EventSource.onerror` or `onclose`, the component reconnects with a `Last-Event-ID` header derived from `sessionStorage`.
- [ ] The server replays any buffered events between the persisted sequence and the new server cursor without producing duplicate DOM rows (idempotent insertion keyed by sequence).
- [ ] After reconnect, `isGenerating` reflects the actual server state from a new `GET /api/generation/status/:chatId` probe (not just the local flag).
- [ ] Reconnect path is throttled (exponential backoff, capped at ~5 s) to avoid hot loops on permanent failures.
- [ ] `/api/generation/status/:chatId` returns `{ isGenerating: boolean, lastSeq: number }` and is owner-scoped.

**Description:**

Extend `connectGenerationSSE` in `src/frontend/alpine/chat-types/core.ts` so that:

1. After every successful SSE event the new method bumps `sessionStorage.getItem('loop-lore:gen:chat:{chatId}:lastSeq')` to the current `seq`.
2. On `EventSource.onerror` or `onclose`, the code reads the persisted sequence and reconnects with `new EventSource(url, { headers: { 'Last-Event-ID': lastSeq } })`. Use a native `EventSource` polyfill if header support is unavailable (Safari).
3. After the reconnect handshake, the component issues a one-shot `GET /api/generation/status/:chatId` and overwrites local `isGenerating` from the response.

Sketch:

```typescript
connectGenerationSSE(chatId) {
  const last = sessionStorage.getItem(`loop-lore:gen:chat:${chatId}:lastSeq`);
  const es = new EventSource(`/api/generation/stream/${chatId}`, { headers: last ? { 'Last-Event-ID': last } : {} });
  es.addEventListener('message', (e) => {
    const seq = JSON.parse(e.data).seq;
    sessionStorage.setItem(`loop-lore:gen:chat:${chatId}:lastSeq`, String(seq));
    // existing handlers...
  });
  es.addEventListener('error', () => this.reconnectAfter(chatId, es));
}
```

The server side already does the replay (`src/generation/stream-buffer.ts.replay(fromSeq)` and `src/generation/generation-routes/stream.ts:47`); no server change is required. The `/api/generation/status/:chatId` endpoint is added under `src/generation/generation-routes/status.ts` as part of this task.

**Acceptance Criteria:**

- [ ] `connectGenerationSSE` writes a per-chat `lastSeq` to `sessionStorage` after each successfully parsed SSE message.
- [ ] On `EventSource.onerror` or `onclose`, the component reconnects with a `Last-Event-ID` header derived from `sessionStorage`.
- [ ] The server replays any buffered events between the persisted sequence and the new server cursor without producing duplicate DOM rows (idempotent insertion keyed by sequence).
- [ ] After reconnect, `isGenerating` reflects the actual server state from a new `GET /api/generation/status/:chatId` probe (not just the local flag).
- [ ] Reconnect path is throttled (exponential backoff, capped at ~5 s) to avoid hot loops on permanent failures.
- [ ] `/api/generation/status/:chatId` returns `{ isGenerating: boolean, lastSeq: number }` and is owner-scoped.

**Notes:**

- `sessionStorage` is keyed per chat so multiple tabs do not share a value; this is intentional for the per-conversation cursor.
- Native `EventSource` in most browsers does not support custom headers; either use the `event-source-polyfill` (already in lockfile) or a thin `fetch` + `ReadableStream` SSE parser. Prefer the polyfill to avoid writing a parser.
- Idempotency for the replay is required or duplicate events appear; piggyback on any existing sequence-keyed de-dup (e.g. message-id) already used by the consumer.

**References:**

- loop-lore `src/frontend/alpine/chat-types/core.ts` — `connectGenerationSSE` (function to extend)
- loop-lore `src/generation/generation-routes/stream.ts:47` — existing `Last-Event-ID` parse entry point
- loop-lore `src/generation/stream-buffer.ts` — `replay(fromSeq)` server-side replay API
- loop-lore `src/generation/generation-routes/` — new `status.ts` for the probe endpoint
- open-webui `src/lib/components/chat/Messages/structuredOutput.ts:515–553` — event accumulation + persisted cursor pattern
- open-webui `src/lib/components/chat/Chat.svelte` — SSE reconnect on transient error


## Resolution

Server status probe: `src/generation/generation-routes/status.ts:50-53` returns `lastSeq` (`buffer ? buffer.currentSequence : null`) alongside `isActive`; `status.ts:38-39` rejects non-participants via `checkChatAccess` (`status.test.ts:177` forbids a non-participant, `status.test.ts:196` covers `lastSeq` null and buffer cursor).

Client reconnect/replay: `src/frontend/alpine/chat-generations.ts`:

- Session-scoped cursor key `loop-lore:gen:chat:{chatId}:lastSeq` with read/write/clear helpers at `chat-generations.ts:56-87`; the in-memory cursor is seeded from `sessionStorage` at `:125`.
- `acceptFrame` (`:204-221`) dedups frames at or below `lastEventId` (`:216`) before resetting reconnect backoff (`:218`), then persists accepted ids to `sessionStorage` (`:219`).
- Capped exponential backoff reconnect (500 ms base, 5000 ms cap, 5 attempts) at `:49-51` and `:138-155`.
- Reconnect status probe `reconcileAndMaybeReconnect` (`:157-202`): resets a stale cursor when the server cursor rewinds (`:175-178`), restores `isGenerating = true` when the probe throws (`:182-191`), and reloads messages (`reloadAfterDone`) on the inactive branch (`:198-201`).
- Initial connect validates the persisted cursor against `/api/v1/generation/status/{chatId}` in `validateSeedAndOpen` (`:315-348`), clearing on rewind (`:328-331`) or probe failure (`:339-340`).
- `cancelGeneration` clears the persisted cursor (`:410-412`).
- `stream-done`/`stream-error` clear the cursor (`:252`, `:271`) and reload on completion (`:264`).

Tests in `src/frontend/alpine/chat-generations.test.ts`: persistence per chat `:759`; seeded cursor + replay dedup `:775`; stale-cursor reset after recreated buffer `:799`; terminal frames clear cursor `:819`; server-rewind reset and replay `:837`; backoff cap `:546`; failed probe restores `isGenerating` `:590`; inactive probe stops reconnecting and reloads messages `:620`; replayed duplicates do not reset backoff `:684`; cancel clears cursor for fresh generation `:1022`.

git issue: 7a625f4
