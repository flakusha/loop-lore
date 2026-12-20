// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { ErrorResponse, } from "../../validation/schemas";
import { emotionJobNotFoundResponse, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { jobs, } from "./jobs";
import type { HandlerOpts, } from "./types";

/**
 * @param _opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, {}, { derive: {}; resolve: {}; schema: {}; standaloneSchema: {}; response: {}; }, { ...; }>}
 */
export function statusRoutes(_opts: HandlerOpts, prefix = "/api",): Elysia {
  return new Elysia()
    // GET /api/export/status/:jobId — Get job status
    .get(`${prefix}/export/status/:jobId`, (ctx,) => {
      const jobId = ctx.params.jobId;
      const job = jobs.get(jobId,);

      const { t, userId, userRole, } = requestAuth(ctx,);
      if (!job) {
        return emotionJobNotFoundResponse(t,);
      }

      // Ownership: only the owning user (or an admin) may read a job's status.
      // 404 — not 403 — so a mismatched caller cannot distinguish "no such job"
      // from "job you may not read" (IDOR: unguessable id is not authorization).
      if (job.userId !== userId && userRole !== "admin") {
        return emotionJobNotFoundResponse(t,);
      }

      return {
        id: job.id,
        status: job.status,
        progress: job.progress,
        total: job.total,
        percentage: job.total > 0 ? Math.round((job.progress / job.total) * 100,) : 0,
        currentStep: job.currentStep,
        createdAt: job.createdAt.toISOString(),
        completedAt: job.completedAt?.toISOString(),
        error: job.error,
      };
    }, {
      response: {
        200: t.Any(),
        401: ErrorResponse,
        404: ErrorResponse,
      },
      detail: {
        summary: "Get export job status",
        description: "Get the current status and progress of an export job.",
        tags: ["Export",],
      },
    },);
}
