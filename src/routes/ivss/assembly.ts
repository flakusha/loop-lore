// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * IVSS scenario assembly routes — read the latest assembly row/history and
 * start a workflow-driven stitch of a scenario's completed fragments.
 */
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, VideoProviderConfig, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { assembleScenario, getAssembly, listAssemblies, } from "../../generation/ivss/assembly";
import type { IvssComfyClient, IvssWorkflowLoader, } from "../../generation/ivss/run-pipeline";
import { IvssStatusError, } from "../../generation/ivss/run-pipeline";
import { ComfyUIClient, } from "../../generation/providers/comfyui";
import { createLogger, } from "../../logger";
import { ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import {
  HttpStatus,
  type HttpStatusCode,
  internalError,
  jsonError,
  jsonResponse,
  requireUserId,
} from "../http-utils";

const log = createLogger().child({ module: "ivss-assembly-routes", },);

/** Declared statuses the assembly service may safely surface verbatim (static domain messages). */
const ALLOWED_ASSEMBLY_STATUSES: Set<number> = new Set([
  HttpStatus.Forbidden,
  HttpStatus.NotFound,
  HttpStatus.Conflict,
],);

/**
 * Resolve a scenario and reject callers that do not own it.
 * @param opts - database, scenario id and authenticated caller
 */
async function ownedScenario(opts: {
  database: Kysely<DB>;
  scenarioId: string;
  userId: string;
},) {
  const scenario = await opts.database.selectFrom("scenarios",).select(["id", "owner_id",],)
    .where("id", "=", opts.scenarioId,).executeTakeFirst();

  if (!scenario) { return jsonError("Scenario not found", HttpStatus.NotFound,); }
  if (scenario.owner_id !== opts.userId) {
    return jsonError("Scenario is not owned by the caller", HttpStatus.Forbidden,);
  }

  return scenario;
}

/**
 * @param opts - config, database, upload dir and optional client factory
 * @returns Elysia plugin with the assembly endpoints
 */
export function ivssAssemblyRoutes(opts: {
  config: Config;
  database: Kysely<DB>;
  uploadDir: string;
  prefix?: string;
  createClient?: (video: VideoProviderConfig,) => IvssComfyClient;
  loadWorkflow?: IvssWorkflowLoader;
},) {
  const prefix = opts.prefix ?? "/api/v1";

  return new Elysia({ name: "ivss-assembly", },)
    .get(`${prefix}/ivss/scenarios/:id/assembly`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }

      const scenario = await ownedScenario({ database: opts.database, scenarioId: ctx.params.id, userId, },);
      if (scenario instanceof Response) { return scenario; }

      const assembly = await getAssembly(opts.database, scenario.id,);
      if (!assembly) { return jsonError("No assembly for this scenario", HttpStatus.NotFound,); }

      return jsonResponse(assembly,);
    }, {
      response: { 200: SuccessResponse, 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse, },
    },)
    .get(`${prefix}/ivss/scenarios/:id/assemblies`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }

      const scenario = await ownedScenario({ database: opts.database, scenarioId: ctx.params.id, userId, },);
      if (scenario instanceof Response) { return scenario; }

      return jsonResponse(await listAssemblies(opts.database, scenario.id,),);
    }, {
      response: { 200: SuccessResponse, 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse, },
    },)
    .post(`${prefix}/ivss/scenarios/:id/assembly`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }

      const scenario = await ownedScenario({ database: opts.database, scenarioId: ctx.params.id, userId, },);
      if (scenario instanceof Response) { return scenario; }

      const video = (opts.config.generation.providers.video ?? [])
        .find((provider,) => provider.name === "comfyui");

      if (!video) {
        return jsonError("No ComfyUI video provider configured", HttpStatus.ServiceUnavailable,);
      }

      try {
        const client = opts.createClient
          ? opts.createClient(video,)
          : new ComfyUIClient({
            baseUrl: video.baseUrl,
            timeout: video.timeout,
            ...(video.apiKey ? { apiKey: video.apiKey, } : {}),
          },);

        const handle = await assembleScenario({
          database: opts.database,
          uploadDir: opts.uploadDir,
          ownerId: userId,
          scenarioId: ctx.params.id,
          client,
          workflowId: ctx.body.workflowId,
          workflowHash: ctx.body.workflowHash,
          workflowVersion: ctx.body.workflowVersion,
          timeoutMs: video.generationTimeout ?? 300_000,
          ...(opts.loadWorkflow ? { loadWorkflow: opts.loadWorkflow, } : {}),
        },);

        // Defensive only: assembleScenario's done never rejects.
        handle.done.then(() => undefined, () => undefined,);
        return jsonResponse({ assemblyId: handle.assemblyId, status: "pending", }, HttpStatus.Accepted,);
      } catch (error) {
        if (error instanceof IvssStatusError && ALLOWED_ASSEMBLY_STATUSES.has(error.status,)) {
          return jsonError(error.message, error.status as HttpStatusCode,);
        }

        return internalError(log, "IVSS assembly failed", error,);
      }
    }, {
      body: t.Object({
        workflowId: t.String({ minLength: 1, },),
        workflowHash: t.String({ minLength: 1, },),
        workflowVersion: t.Optional(t.String(),),
      },),
      response: {
        202: SuccessResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        409: ErrorResponse,
        422: ErrorResponse,
        500: ErrorResponse,
        503: ErrorResponse,
      },
    },);
}
