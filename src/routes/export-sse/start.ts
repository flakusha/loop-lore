// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import crypto from "node:crypto";
import { loadConfig, } from "../../config/load";
import { getLogger, type Logger, } from "../../logger";
import { resolveUserIdFromRequest, } from "../../middleware/auth";
import { ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import { HttpStatus, jsonError, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { type ExportSseBody, jobs, processExport, sseData, storeExportJob, } from "./jobs";
import type { ExportJob, HandlerOpts, } from "./types";

/**
 * Lazily resolve the module logger (null before logger init).
 * @returns the child logger, or null when no root logger exists yet
 */
function log(): Logger | null {
  try {
    return getLogger().child({ module: "export-sse", },);
  } catch {
    return null;
  }
}

/**
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, {}, { derive: {}; resolve: {}; schema: {}; standaloneSchema: {}; response: {}; }, { ...; }>}
 */
export function startRoutes(
  { database, processExport: runExport = processExport, pollMs = 100, }: HandlerOpts,
  prefix = "/api",
): Elysia {
  return new Elysia()
    // POST /api/export/progress — Start export and return SSE stream
    .post(`${prefix}/export/progress`, async (ctx,) => {
      const { auth: authConfig, } = loadConfig();
      // Prefer the identity already resolved by the global auth derive
      // (elysia-app.ts) so the job is owned by the same user the status/
      // download ownership guards compare against. Fall back only when the
      // route is mounted without that derive (direct test mounts).
      const auth = requestAuth(ctx,);
      const userId = auth.userId ??
        await resolveUserIdFromRequest(ctx.request, database, authConfig.demoUsername, authConfig,);

      if (!userId) {
        return jsonError({
          message: auth.t?.("errors.unauthorized",) ?? "Unauthorized",
          status: HttpStatus.Unauthorized,
        },);
      }

      const jobId = crypto.randomUUID();
      const job: ExportJob = {
        id: jobId,
        userId,
        status: "queued",
        progress: 0,
        total: 0,
        currentStep: "Queued...",
        createdAt: new Date(),
      };

      storeExportJob(job,);

      // Start processing in background
      void (async () => {
        try {
          await runExport(jobId, (ctx.body ?? {}) as ExportSseBody, database, userId,);
        } catch (error) {
          log()?.error(
            "Export job failed",
            error instanceof Error ? error : new Error(String(error,),),
            { jobId, userId, },
          );
        }
      })();

      // Return SSE stream
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        /**
         * @param {unknown} controller
         * @returns {void}
         */
        start(controller,) {
          // Client disconnects mid-stream make any further controller op throw
          // ("Controller is already closed"). Every enqueue/close below runs
          // through safeEnqueue/safeClose so the poller tears down quietly
          // instead of throwing from a setInterval tick
          // (BUG-export-sse-start-throws-controller-is-already-closed-on-clie).
          let closed = false;
          const interval = setInterval(poll, pollMs,);

          function teardown(): void {
            closed = true;
            clearInterval(interval,);
            try {
              controller.close();
            } catch {
              // Already closed by the runtime after client disconnect.
            }
          }

          function safeEnqueue(chunk: Uint8Array,): void {
            if (closed) { return; }
            try {
              controller.enqueue(chunk,);
            } catch {
              teardown();
            }
          }

          function poll(): void {
            if (closed) { return; }
            const currentJob = jobs.get(jobId,);
            if (!currentJob) {
              teardown();
              return;
            }

            // Send progress update
            const percentage = currentJob.total > 0
              ? Math.round((currentJob.progress / currentJob.total) * 100,)
              : 0;

            safeEnqueue(encoder.encode(sseData({
              type: "progress",
              jobId,
              progress: currentJob.progress,
              total: currentJob.total,
              percentage,
              currentStep: currentJob.currentStep,
            },),),);

            if (closed) { return; }

            // Send completion event
            if (currentJob.status === "completed") {
              safeEnqueue(encoder.encode(sseData({
                type: "completed",
                jobId,
                downloadUrl: `/api/v1/export/download/${jobId}`,
                totalItems: currentJob.total,
                completedAt: currentJob.completedAt?.toISOString(),
              },),),);

              teardown();
            } else if (currentJob.status === "failed") {
              safeEnqueue(encoder.encode(sseData({
                type: "failed",
                jobId,
                error: currentJob.error,
              },),),);

              teardown();
            }
          }

          safeEnqueue(encoder.encode(sseData({
            type: "job_created",
            jobId,
            status: job.status,
          },),),);
        },
      },);

      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          "Connection": "keep-alive",
        },
      },);
    }, {
      // t.Optional so an empty-body POST (old clients, curl one-liners)
      // still validates and falls back to the characters+chats defaults.
      body: t.Optional(t.Object({
        include: t.Optional(t.Array(t.String({ maxLength: 32, },),),),
        format: t.Optional(t.String({ maxLength: 16, },),),
        chat_ids: t.Optional(t.Array(t.String({ maxLength: 128, },),),),
      },),),
      response: {
        200: SuccessResponse,
        401: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Start export with SSE progress",
        description: "Start a character export job and receive real-time progress via Server-Sent Events.",
        tags: ["Export",],
      },
    },);
}
