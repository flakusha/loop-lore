// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Personas Controller
 *
 * Elysia plugin for persona CRUD operations.
 */
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { createRequestContext, } from "../middleware/types";
import { requestAuth, } from "../routes/http-utils/handler-context";
import {
  handleConvertToCharacter,
  handleCreatePersona,
  handleDeletePersona,
  handleGetPersona,
  handleListPersonas,
  handleUpdatePersona,
} from "./handlers";

// ── Elysia Plugin ─────────────────────────────────────────────────
/**
 * Build the Elysia route plugin for persona CRUD.
 * @param root0 - plugin config
 * @param root0.database - Kysely DB handle
 * @param prefix
 * @returns `Elysia` instance wired to the persona routes.
 */
export function personaRoutes({ database, }: { database: Kysely<DB> }, prefix = "/api",) {
  return new Elysia({ name: "personas", },)
    .get(`${prefix}/personas`, async (ctx,) => {
      const context = createRequestContext(requestAuth(ctx,),);

      return handleListPersonas({ database, context, },);
    },)
    .post(`${prefix}/personas`, async (ctx,) => {
      const context = createRequestContext(requestAuth(ctx,),);

      const body = ctx.body as Record<string, unknown>;
      return handleCreatePersona({ database, body, context, },);
    },)
    .get(`${prefix}/personas/:id`, async (ctx,) => {
      const context = createRequestContext(requestAuth(ctx,),);

      return handleGetPersona({ database, personaId: ctx.params.id, context, },);
    },)
    .patch(`${prefix}/personas/:id`, async (ctx,) => {
      const context = createRequestContext(requestAuth(ctx,),);

      const body = ctx.body as Record<string, unknown>;
      return handleUpdatePersona({ database, personaId: ctx.params.id, body, context, },);
    },)
    .delete(`${prefix}/personas/:id`, async (ctx,) => {
      const context = createRequestContext(requestAuth(ctx,),);

      return handleDeletePersona({ database, personaId: ctx.params.id, context, },);
    },)
    .post(`${prefix}/personas/:id/convert-to-character`, async (ctx,) => {
      const context = createRequestContext(requestAuth(ctx,),);

      return handleConvertToCharacter({ database, personaId: ctx.params.id, context, },);
    },);
}
