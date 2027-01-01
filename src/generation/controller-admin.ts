// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Generation Controller — admin tail routes.
 *
 * Prompt-improve, test-connection, quota, and settings-backup routes split
 * out of controller.ts (size gate); registration order and route detail /
 * schemas are unchanged from the pre-split plugin.
 */

import { type Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../config/schema";
import type { DB, } from "../db/schema";
import { requestAuth, } from "../routes/http-utils/handler-context";
import { promptBodyError, PromptImproveBody, } from "../validation/schemas/generation";
import {
  handleBackupDelete,
  handleBackupHashes,
  handleBackupRestore,
  handleQuotaOverride,
  handleQuotaState,
  handleTestConnection,
} from "./generation-routes";
import { handlePromptImprove, } from "./prompt-route";

/**
 * Read the parsed JSON body already populated on the Elysia context.
 * Elysia's body inference pre-parses JSON whenever a handler references
 * `ctx.body` or any helper that does so, so re-parsing the raw request
 * stream would throw "Body already used". See
 * BUG-asset-link-share-json-routes-500-body-already-used-elysia-su
 * for the upstream precedent (asset-links fix 5a647564).
 * @param ctx
 * @param ctx.body
 */
export function readBody(ctx: { body: unknown },): unknown {
  return ctx.body;
}

/**
 * Register the prompt/quota/test-connection admin routes on the generation app.
 * @param app - the Elysia app built by generationRoutes
 * @param deps - shared registration deps
 * @param deps.database
 * @param deps.config
 * @param deps.prefix
 */
export function registerGenerationAdminRoutes(
  app: Elysia,
  { database, config, prefix, }: { database: Kysely<DB>; config: Config; prefix: string },
): void {
  app.post(`${prefix}/generation/prompt`, async (ctx,) => {
    const auth = requestAuth(ctx,);
    return handlePromptImprove(readBody(ctx,), database, auth.userId ?? undefined, auth.userRole,);
  }, {
    body: PromptImproveBody,
    error({ code, error, set, },) {
      if (code !== "VALIDATION") { return; }

      // Keep the route's legacy 400 envelope instead of Elysia's 422 default.
      set.status = 400;
      return promptBodyError(error.value,) ?? { error: "Invalid request body", status: 400, };
    },
  },);

  app.post(`${prefix}/generation/test-connection`, async (ctx,) => {
    const auth = requestAuth(ctx,);
    return handleTestConnection(readBody(ctx,), config, auth.userId ?? undefined, database,);
  },);

  app.get(`${prefix}/generation/quota-state`, async (ctx,) => {
    const auth = requestAuth(ctx,);
    return handleQuotaState(database, auth.userId ?? undefined, auth.userRole,);
  },);

  app.post(`${prefix}/generation/quota/override`, async (ctx,) => {
    const auth = requestAuth(ctx,);
    return handleQuotaOverride(readBody(ctx,), database, auth.userId ?? undefined, auth.userRole,);
  },);
}

/**
 * Register backup routes (data-safety) independently of generation features.
 * @param app - the Elysia app to mount backup routes on
 * @param deps - shared registration deps
 * @param deps.database
 * @param deps.config
 * @param deps.prefix
 */
export function registerBackupRoutes(
  app: Elysia,
  { database, prefix, }: { database: Kysely<DB>; config: Config; prefix: string },
): void {
  app.get(`${prefix}/settings/backups/hashes`, async (ctx,) => {
    const auth = requestAuth(ctx,);
    return handleBackupHashes(database, auth.userId ?? undefined, auth.userRole,);
  },);

  app.post(`${prefix}/settings/backups/:id/restore`, async (ctx,) => {
    const auth = requestAuth(ctx,);
    const params = ctx.params as { id?: string };
    return handleBackupRestore(readBody(ctx,), params.id ?? "", database, auth.userId ?? undefined, auth.userRole,);
  },);

  app.delete(`${prefix}/settings/backups/:id`, async (ctx,) => {
    const auth = requestAuth(ctx,);
    const params = ctx.params as { id?: string };
    return handleBackupDelete(params.id ?? "", database, auth.userId ?? undefined,);
  },);
}
