// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Builder chain CRUD routes (owner-scoped):
 *
 *   GET    /api/v1/comfyui-builder/chains       — list
 *   POST   /api/v1/comfyui-builder/chains       — create
 *   GET    /api/v1/comfyui-builder/chains/:id   — retrieve
 *   PATCH  /api/v1/comfyui-builder/chains/:id   — update (owner only)
 *   DELETE /api/v1/comfyui-builder/chains/:id   — delete (owner only)
 */
import { Type, } from "@sinclair/typebox";
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import {
  createChain,
  deleteChain,
  getChain,
  listChains,
  updateChain,
} from "../../generation/builder";
import { TemplateValidationError, } from "../../generation/template-service";
import { getLogger, } from "../../logger";
import { notFound, } from "../../validation/middleware";
import {
  ChainCreateBody,
  type ChainCreateBodyT,
  ChainUpdateBody,
  type ChainUpdateBodyT,
  ErrorResponse,
  SuccessResponse,
} from "../../validation/schemas";
import {
  HttpStatus,
  internalError,
  jsonCreated,
  jsonError,
  jsonResponse,
  withUserAuth,
} from "../http-utils";

const IdParams = Type.Object({ id: Type.String(), },);

/**
 * @param root0 - Handler options
 * @param root0.database - Kysely database handle
 * @param prefix - Route prefix
 * @returns the Elysia plugin mounting the chain CRUD routes
 */
export function builderChainRoutes(
  { database, }: { database: Kysely<DB> },
  prefix = "/api",
) {
  return new Elysia({ name: "comfyui-builder-chains", },)
    .get(`${prefix}/comfyui-builder/chains`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        const chains = await listChains(database, userId,);
        return jsonResponse({ chains, },);
      },), {
      response: { 200: SuccessResponse, 401: ErrorResponse, },
      detail: { summary: "List builder chains", tags: ["ComfyUI Builder",], },
    },)
    .post(`${prefix}/comfyui-builder/chains`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        const body = ctx.body as ChainCreateBodyT;
        try {
          const chain = await createChain(database, userId, {
            name: body.name,
            description: body.description,
            steps: body.steps,
          },);

          return jsonCreated({ chain, },);
        } catch (error) {
          if (error instanceof TemplateValidationError) {
            return jsonError({
              message: error.message,
              status: HttpStatus.BadRequest,
            },);
          }

          return internalError(
            getLogger().child({ module: "comfyui-builder-chains", },),
            "create builder chain",
            error,
          );
        }
      },), {
      body: ChainCreateBody,
      response: { 201: SuccessResponse, 400: ErrorResponse, 401: ErrorResponse, 500: ErrorResponse, },
      detail: { summary: "Create a builder chain", tags: ["ComfyUI Builder",], },
    },)
    .get(`${prefix}/comfyui-builder/chains/:id`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        const chain = await getChain(database, ctx.params.id, userId,);
        if (!chain) { return notFound("Chain not found",); }
        return jsonResponse({ chain, },);
      },), {
      params: IdParams,
      response: { 200: SuccessResponse, 401: ErrorResponse, 404: ErrorResponse, },
      detail: { summary: "Retrieve a builder chain", tags: ["ComfyUI Builder",], },
    },)
    .patch(`${prefix}/comfyui-builder/chains/:id`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        const body = ctx.body as ChainUpdateBodyT;
        try {
          const chain = await updateChain(database, ctx.params.id, userId, body,);
          if (!chain) { return notFound("Chain not found",); }
          return jsonResponse({ chain, },);
        } catch (error) {
          if (error instanceof TemplateValidationError) {
            return jsonError({
              message: error.message,
              status: HttpStatus.BadRequest,
            },);
          }

          return internalError(
            getLogger().child({ module: "comfyui-builder-chains", },),
            "update builder chain",
            error,
          );
        }
      },), {
      params: IdParams,
      body: ChainUpdateBody,
      response: {
        200: SuccessResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        404: ErrorResponse,
        500: ErrorResponse,
      },
      detail: { summary: "Update a builder chain", tags: ["ComfyUI Builder",], },
    },)
    .delete(`${prefix}/comfyui-builder/chains/:id`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        const deleted = await deleteChain(database, ctx.params.id, userId,);
        if (!deleted) { return notFound("Chain not found",); }
        return new Response(null, { status: 204, },);
      },), {
      params: IdParams,
      response: { 204: t.Void(), 401: ErrorResponse, 404: ErrorResponse, },
      detail: { summary: "Delete a builder chain", tags: ["ComfyUI Builder",], },
    },);
}
