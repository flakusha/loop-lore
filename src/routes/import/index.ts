// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/routes/import.ts
//
// Character import routes.
// Handles import via multipart upload with auto-detection.
// Supports CHARX asset auto-import (avatars, audio, etc.).

import { Type, } from "@sinclair/typebox";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { CharacterSource, } from "../../characters/sources/types";
import type { AuthConfig, Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { authenticate, } from "../../middleware/auth";
import { can, } from "../../users/permissions";
import { ErrorResponse, } from "../../validation/schemas";
import { HttpStatus, jsonError, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { handleImport, } from "./handle";
import { lorebookSourceRoutes, } from "./lorebook-source";
import { remoteImportRoutes, } from "./remote";
import { sourceUpdateRoutes, } from "./source-update";
import { thumbnailRoutes, } from "./thumbnail";
import { urlImportRoutes, } from "./url-import";

/**
 * @param root0
 * @param root0.database
 * @param root0.config
 * @param root0.config.auth
 * @param root0.config.assets
 * @param root0.config.assets.uploadDir
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, {}, { derive: {}; resolve: {}; schema: {}; standaloneSchema: {}; response: {}; }, { ...; }>}
 */
export function importRoutes(
  { database, config, sources, }: {
    database: Kysely<DB>;
    config: {
      auth: AuthConfig;
      assets?: { uploadDir?: string; maxFileSize?: number };
      nsfw?: Config["nsfw"];
    };
    sources?: CharacterSource[];
  },
  prefix = "/api",
): Elysia {
  const uploadDir = config.assets?.uploadDir;

  return new Elysia({ name: "import", },).post(`${prefix}/actors/import`, async (ctx,) => {
    const t = requestAuth(ctx,).t;
    // authenticate directly before .derive()
    const authResult = await authenticate({ request: ctx.request, database, authConfig: config.auth, },);
    if (authResult instanceof Response) { return authResult; }
    if (!authResult.context.userId) {
      return jsonError({
        message: "Missing or invalid Authorization header",
        status: HttpStatus.Unauthorized,
      },);
    }

    if (!can(authResult.context.userRole, "import.own",)) {
      return jsonError({
        message: t?.("errors.forbidden",) ?? "Forbidden",
        status: HttpStatus.Forbidden,
      },);
    }

    // Same fallback convention as the admin db-backup upload route.
    return handleImport(
      ctx.request,
      database,
      authResult.context.userId,
      uploadDir,
      config.assets?.maxFileSize,
    );
  }, {
    // parse: "none" — handler uses ctx.request directly for both multipart
    // and JSON variants; sibling JSON routes in sub-plugins would otherwise
    // force inference.body=true and consume the multipart stream.
    parse: "none",
    response: {
      201: Type.Object({
        id: Type.String(),
        name: Type.String(),
        format: Type.String(),
        warnings: Type.Array(Type.String(),),
        assets_imported: Type.Number(),
        lore_entries_imported: Type.Number(),
      },),
      400: ErrorResponse,
      401: ErrorResponse,
      403: ErrorResponse,
      422: ErrorResponse,
    },
    detail: {
      summary: "Import a character",
      description:
        "Import a character card from a file upload. Supports CHARX, PNG, and JSON formats with auto-detection and asset import.",
      tags: ["Import",],
    },
  },)
    .use(remoteImportRoutes({ database, config, sources, }, prefix,),)
    .use(thumbnailRoutes({ database, config, sources, }, prefix,),)
    .use(urlImportRoutes({ database, config, }, prefix,),)
    .use(sourceUpdateRoutes({ database, config, }, prefix,),)
    .use(lorebookSourceRoutes({ database, config, }, prefix,),);
}
