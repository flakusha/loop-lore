// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * SSE progress fan-out for the image-edit run route. Reuses the provider's
 * existing `onProgress` seam (fed by ComfyUI `subscribeProgress`) rather than
 * opening a second WebSocket client.
 */
import { sseData, } from "../../../../src/generation/generate-route/sse-utils";
import { API_META, } from "../../../../src/routes/http-utils";
import type { ImageEditProgress, } from "./types";

/**
 * Return an SSE Response when the caller opts in via `Accept: text/event-stream`,
 * otherwise null so the route keeps its JSON response unchanged.
 * @param request
 * @param execute - runs the provider with a progress callback
 */
export function streamImageEditProgress(
  request: Request,
  execute: (onProgress: (progress: ImageEditProgress,) => void,) => Promise<unknown>,
): Response | null {
  if (!request.headers.get("accept",)?.includes("text/event-stream",)) { return null; }

  const encoder = new TextEncoder();
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller,) {
      const emit = (event: string, payload: unknown,) => {
        if (cancelled) { return; }
        try {
          controller.enqueue(encoder.encode(`event: ${event}\n${sseData(payload,)}`,),);
        } catch {
          cancelled = true;
        }
      };

      try {
        const results = await execute((progress,) => emit("progress", progress,));
        emit("done", { data: results, meta: API_META, },);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error,);
        emit("error", { error: `Image edit failed: ${message}`, },);
      } finally {
        cancelled = true;
        try {
          controller.close();
        } catch { /* already closed */ }
      }
    },
    cancel() {
      cancelled = true;
    },
  },);

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  },);
}
