// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import { checkChatAccess, } from "../../chat/service";
import type { DB, } from "../../db/schema";
import { forbiddenResponse, jsonError, requireUserId, } from "../../routes/http-utils";
import { safeJsonStringify, } from "../../utils";
import { parseIntOr, } from "../../utils/parse-number";
import { getBuffer, } from "../index";
import { STREAM_THINKING_TYPE, } from "../stream-buffer";
import type { StreamEvent, } from "../stream-buffer";

/** Reconnect delay advertised to EventSource clients (ms). */
const SSE_RETRY_MS = 3000;

/**
 * Format one SSE frame. The `id` is the replay cursor to echo as
 * `Last-Event-ID`: `StreamBuffer.replay(from)` returns events with
 * `sequence >= from`, so emitting `sequence + 1` makes the next reconnect
 * resume strictly after this event.
 * @param type
 * @param data
 * @param id
 * @returns Complete SSE frame ending in a blank line.
 */
function formatSseFrame(type: string, data: string, id: number,): string {
  const dataBlock = Array.from(data.split("\n",), (line,) => `data: ${line}`,).join("\n",);
  return `id: ${id}\nevent: ${type}\n${dataBlock}\n\n`;
}

/**
 * Wire event name for one buffered event. Thinking buffers under its
 * dedicated type so markdown-mode subscribers render it through the
 * thinking sink without touching the assistant row; HTML mode keeps the
 * legacy `stream-update` framing byte-identical to before this type
 * existed.
 * @param event
 * @param markdown
 * @returns {string}
 */
function wireEventType(event: StreamEvent, markdown: boolean,): string {
  if (event.type !== STREAM_THINKING_TYPE) { return event.type; }
  return markdown ? STREAM_THINKING_TYPE : "stream-update";
}

/**
 * SSE `id:` for a synthetic terminal frame. Event frames emit
 * `sequence + 1`, so the terminal cursor advances past the last emitted id
 * (and stays at the origin 0 when no events exist) to keep ids strictly
 * increasing within one stream.
 * @param currentSequence - `StreamBuffer.currentSequence` (next sequence to assign).
 * @returns Monotonic replay cursor for the terminal frame.
 */
function terminalFrameId(currentSequence: number,): number {
  return currentSequence === 0 ? 0 : currentSequence + 1;
}

/**
 * GET /api/generation/stream/:chatId
 *
 * HTMX SSE endpoint for streaming generation updates.
 * - Replays buffered events for reconnecting clients
 * - Subscribes to live events until generation completes or errors
 * - Sends keepalive pings every 15s
 * - Closes connection on done/error or 30s of idle (no buffer)
 * @param chatId
 * @param headers
 * @param database
 * @param userId
 * @param userRole
 * @returns {Promise<Response>}
 */
export async function handleGenerationStream(
  chatId: string,
  headers: Headers,
  database: Kysely<DB>,
  userId?: string,
  userRole?: string | null,
  markdown = false,
): Promise<Response> {
  if (!chatId) {
    return jsonError({ message: "chatId is required", status: 400, },);
  }

  // Authorization: only admin, creator, or a participant may subscribe to a
  // chat's SSE stream — the buffered events can contain message content
  // (BUG-generation-control-plane-routes-lack-authorization). Deny before
  // opening the stream.
  const authUserId = requireUserId({ userId, },);
  if (typeof authUserId !== "string") { return authUserId; }
  const access = await checkChatAccess(database, chatId, authUserId, userRole,);
  if (!access.ok) { return forbiddenResponse(); }

  // Parse Last-Event-ID for SSE reconnect
  const lastEventId = headers?.get("Last-Event-ID",);

  const replayFrom = lastEventId ? parseIntOr(lastEventId, 0,) : 0;

  let cleanup: (() => void) | undefined;

  const sseStream = new ReadableStream({
    /**
     * @param {unknown} controller
     * @returns {Promise<void>}
     */
    async start(controller,) {
      const encoder = new TextEncoder();
      // Send the reconnect delay once at stream start. The browser applies it
      // to every native EventSource reconnect on this stream.
      controller.enqueue(encoder.encode(`retry: ${SSE_RETRY_MS}\n\n`,),);
      // Markdown acceptance marker (contract rule 2): an SSE comment, so
      // EventSource and the web parser ignore it; absence ⇒ markdown off.
      if (markdown) {
        controller.enqueue(encoder.encode(": format markdown\n\n",),);
      }

      const buffer = await waitForBuffer(chatId, 15_000,);
      if (!buffer) {
        controller.enqueue(
          encoder.encode(formatSseFrame("stream-error", "No active generation", 0,),),
        );

        controller.close();
        return;
      }

      for (const event of buffer.replay(replayFrom,)) {
        controller.enqueue(
          encoder.encode(
            formatSseFrame(
              wireEventType(event, markdown,),
              markdown ? event.text ?? event.html : event.html,
              event.sequence + 1,
            ),
          ),
        );
      }

      if (buffer.isDone) {
        try {
          controller.enqueue(
            encoder.encode(formatSseFrame("stream-done", "{}", terminalFrameId(buffer.currentSequence,),),),
          );

          controller.close();
        } catch {
          // Ignore
        }

        return;
      }

      if (buffer.hasError) {
        try {
          const payload = safeJsonStringify({ error: String(buffer.hasError,), },);
          controller.enqueue(
            encoder.encode(
              formatSseFrame(
                "stream-error",
                payload.ok ? payload.value : "{}",
                terminalFrameId(buffer.currentSequence,),
              ),
            ),
          );

          controller.close();
        } catch {
          // Ignore
        }

        return;
      }

      // Terminal frames must tear down the keepalive timer and detach this
      // stream's subscribers from the buffer: the buffer outlives the
      // response by up to 300s, and leaving the closures attached pins the
      // (closed) controller and re-fires on the NEXT generation's done/error.
      const unsubscribe = buffer.subscribe(
        (event,) => {
          try {
            controller.enqueue(
              encoder.encode(
                formatSseFrame(
                  wireEventType(event, markdown,),
                  markdown ? event.text ?? event.html : event.html,
                  event.sequence + 1,
                ),
              ),
            );
          } catch {
            // Controller might be closed — ignore
          }
        },
        () => {
          try {
            cleanup?.();
            controller.enqueue(
              encoder.encode(formatSseFrame("stream-done", "{}", terminalFrameId(buffer.currentSequence,),),),
            );

            controller.close();
          } catch {
            // Ignore
          }
        },
        (error: unknown,) => {
          try {
            cleanup?.();
            const payload = safeJsonStringify({ error: String(error,), },);
            controller.enqueue(
              encoder.encode(
                formatSseFrame(
                  "stream-error",
                  payload.ok ? payload.value : "{}",
                  terminalFrameId(buffer.currentSequence,),
                ),
              ),
            );

            controller.close();
          } catch {
            // Ignore
          }
        },
      );

      const keepalive = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(": keepalive\n\n",),);
        } catch {
          clearInterval(keepalive,);
        }
      }, 15_000,);

      cleanup = () => {
        clearInterval(keepalive,);
        unsubscribe();
      };
    },
    /**
     * @returns {void}
     */
    cancel() {
      cleanup?.();
    },
  },);

  return new Response(sseStream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      Vary: "Accept",
    },
  },);
}

/**
 * Wait up to `timeoutMs` for a StreamBuffer to appear for the given chat.
 * Returns null if timed out or no generation is active.
 * @param chatId
 * @param timeoutMs
 */
async function waitForBuffer(chatId: string, timeoutMs: number,): Promise<ReturnType<typeof getBuffer>> {
  // Buffer may already exist (created before LLM call starts)
  const existing = getBuffer(chatId,);
  if (existing) { return existing; }

  // Poll for buffer — don't check isChatGenerating because the generation
  // may have completed before the SSE client connects. The buffer lives
  // for 300s after completion, so we can still replay events.
  return new Promise((resolve,) => {
    const start = Date.now();
    const check = () => {
      if (Date.now() - start > timeoutMs) {
        resolve(undefined,);
        return;
      }

      const buf = getBuffer(chatId,);
      if (buf) {
        resolve(buf,);
        return;
      }

      setTimeout(check, 200,);
    };

    check();
  },);
}
