// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/routes/export.ts
//
// Bulk export routes — export characters, chats, worlds, assets as ZIP archive.
//
// POST /api/export
// Returns a ZIP archive with all requested data.

import { Elysia, t, } from "elysia";
import JSZip from "jszip";
import { loadConfig, } from "../config/load";
import { resolveUserIdFromRequest, } from "../middleware/auth";
import { ErrorResponse, SuccessResponse, } from "../validation/schemas";
import {
  exportAssetsToZip,
  exportCharactersToZip,
  exportChatsToZip,
  exportLocationsToZip,
  exportStoryToZip,
  exportWorldsToZip,
  finalizeExportZip,
} from "./export-shared";
import { HttpStatus, jsonError, } from "./http-utils";
import { type HandlerOpts, requestAuth, } from "./http-utils/handler-context";

/**
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, {}, { derive: {}; resolve: {}; schema: {}; standaloneSchema: {}; response: {}; }, { ...; }>}
 */
export function exportRoutes({ database, }: HandlerOpts, prefix = "/api",): Elysia {
  return new Elysia({ name: "export", },).post(`${prefix}/export`, async (ctx,) => {
    const fullConfig = loadConfig();
    const { auth: authConfig, } = fullConfig;
    // Prefer the identity already resolved by the global auth derive
    // (elysia-app.ts) so the export is owned by the same user the
    // status/download ownership guards compare against. The resolver is
    // only a fallback for direct test mounts, and it must use the
    // CONFIGURED demo username - the hardcoded "solo" resolved a phantom
    // user and exported an empty archive.
    const auth = requestAuth(ctx,);
    const userId = auth.userId ??
      await resolveUserIdFromRequest(ctx.request, database, authConfig.demoUsername, authConfig,);

    if (!userId) {
      return jsonError({
        message: auth.t?.("errors.unauthorized",) ?? "Unauthorized",
        status: HttpStatus.Unauthorized,
      },);
    }

    // TypeBox validates the shape at the boundary: a wrong-typed `include`
    // can no longer throw inside the handler, and `chat_ids` is a typed
    // string array before it reaches Kysely's `in` filter (RA-07).
    const body = (ctx.body ?? {}) as {
      include?: string[];
      format?: string;
      chat_ids?: string[];
    };

    const include = body.include ?? ["characters", "chats",];
    const format = body.format ?? "json";
    const chatIds = body.chat_ids;

    const zip = new JSZip();
    const counts: Record<string, number> = {};
    const checksums: Record<string, string> = {};

    const exportCtx = {
      database,
      userId,
      zip,
      checksums,
      format,
      chatIds,
      counts,
      // BUG-regex-transform-runs-at-store-time-not-render-time: pass the
      // loaded config so per-message transforms match the user-visible
      // pipeline at export time.
      config: fullConfig,
      requestId: "requestId" in ctx && typeof ctx.requestId === "string" ? ctx.requestId : undefined,
    };

    // Export characters
    if (include.includes("characters",)) {
      await exportCharactersToZip(exportCtx,);
    }

    // Export chats
    if (include.includes("chats",)) {
      await exportChatsToZip(exportCtx,);
    }

    // Export worlds
    if (include.includes("worlds",)) {
      await exportWorldsToZip(exportCtx,);
    }

    // Export locations
    if (include.includes("locations",)) {
      await exportLocationsToZip(exportCtx,);
    }

    // Export story state
    if (include.includes("story",)) {
      await exportStoryToZip(exportCtx,);
    }

    // Export assets
    if (include.includes("assets",)) {
      await exportAssetsToZip(exportCtx,);
    }

    // Build metadata
    const now = new Date();
    const zipBuffer = await finalizeExportZip({
      zip,
      checksums,
      counts,
      userId,
      now,
      format,
      include,
    },);

    const timestamp = now.toISOString().slice(0, 10,);

    return new Response(new Uint8Array(zipBuffer,), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="loop-lore-export-${timestamp}.zip"`,
      },
    },);
  }, {
    body: t.Object({
      include: t.Optional(t.Array(t.String({ maxLength: 32, },),),),
      format: t.Optional(t.String({ maxLength: 16, },),),
      chat_ids: t.Optional(t.Array(t.String({ maxLength: 128, },),),),
    },),
    response: {
      200: SuccessResponse,
      401: ErrorResponse,
      422: ErrorResponse,
    },
    detail: {
      summary: "Export data as ZIP archive",
      description: "Bulk export characters, chats, worlds, and assets as a ZIP archive with manifest and checksums.",
      tags: ["Export",],
    },
  },);
}
