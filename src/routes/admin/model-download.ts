// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin model-acquisition routes: plan a file set from a model source
 * (HuggingFace or ModelScope) into a ComfyUI model folder, then start, poll
 * and cancel the download.
 *
 * Mounted at `/api/v1` from `src/elysia-app.ts`; every handler carries the
 * `admin.system` guard itself. The v1 barrel's governance hooks are passed in
 * route-locally by the caller (the same pattern as the assets upload route),
 * so mounting outside the barrel does not skip throttling or metrics.
 */

import { type Context, Elysia, type Static, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import {
  createModelDownloadService,
  type ModelDownloadErrorCode,
  type ModelDownloadRequest,
  type ModelDownloadService,
} from "../../generation/model-acquisition/service";
import { ErrorResponse, } from "../../validation/schemas";
import {
  AdminModelDownloadJobResponse,
  AdminModelDownloadJobsResponse,
  AdminModelDownloadPlanBody,
  AdminModelDownloadPlanResponse,
  AdminModelDownloadStartBody,
} from "../../validation/schemas/model-download";
import {
  ErrorCode,
  HttpStatus,
  type HttpStatusCode,
  jsonError,
  jsonResponse,
  withPermissionAuth,
} from "../http-utils";
import type { AuthContext, } from "../http-utils/handler-context";

/** Auth fields populated by the global derive; tests inject the same shape. */
type Ctx = Context & AuthContext;

/** Plan request context. */
type PlanCtx = Ctx & { readonly body?: Static<typeof AdminModelDownloadPlanBody> };

/** Start request context. */
type StartCtx = Ctx & { readonly body?: Static<typeof AdminModelDownloadStartBody> };

/** Per-job context. */
type IdCtx = Ctx & { readonly params?: Readonly<Record<string, string>> };

/** Options for {@link modelDownloadRoutes}. */
export interface ModelDownloadRouteOpts {
  /** Database handle (fit lookup only). */
  database: Kysely<DB>;
  /** Server config (honkbox endpoint resolution). */
  config: Config;
  /** Models root override; defaults to the environment variable. */
  modelsRoot?: string;
  /** Environment snapshot; defaults to `process.env`. */
  env?: Record<string, string | undefined>;
  /** Transport seam for tests. */
  fetchImpl?: typeof fetch;
  /** Set false to skip the honkbox preference probe. */
  honkbox?: boolean;
  /** Job id seam for tests. */
  idFactory?: () => string;
  /** Clock seam for tests. */
  now?: () => number;
  /** v1 governance before-hook, carried route-locally outside the barrel. */
  beforeHandle?: ((ctx: unknown,) => void)[];
  /** v1 governance after-hook, carried route-locally outside the barrel. */
  afterHandle?: ((ctx: unknown,) => void)[];
}

const ERROR_STATUS: Record<ModelDownloadErrorCode, HttpStatusCode> = {
  invalid: HttpStatus.BadRequest,
  "not-configured": HttpStatus.ServiceUnavailable,
  conflict: HttpStatus.Conflict,
  "not-found": HttpStatus.NotFound,
  upstream: HttpStatus.BadGateway,
};

const ERROR_CODES: Record<ModelDownloadErrorCode, ErrorCode> = {
  invalid: ErrorCode.BadRequest,
  "not-configured": ErrorCode.ServiceUnavailable,
  conflict: ErrorCode.Conflict,
  "not-found": ErrorCode.NotFound,
  upstream: ErrorCode.BadGateway,
};

/**
 * @param error - sanitized failure message
 * @param code - failure class
 * @returns the JSON error response
 */
function failure(error: string, code: ModelDownloadErrorCode,): Response {
  return jsonError({ message: error, status: ERROR_STATUS[code], code: ERROR_CODES[code], },);
}

/**
 * @param ctx - request context carrying the validated plan body
 * @param service - acquisition service
 * @returns the plan or an error response
 */
async function handlePlan(ctx: PlanCtx, service: ModelDownloadService,): Promise<Response> {
  if (!ctx.body) {
    return failure("request body is required", "invalid",);
  }

  const request: ModelDownloadRequest = ctx.body;
  const result = await withPermissionAuth(ctx, "admin.system", () => service.plan(request,),);
  if (result instanceof Response) { return result; }
  return result.ok ? jsonResponse(result.plan,) : failure(result.error, result.code,);
}

/**
 * @param ctx - request context carrying the validated start body
 * @param service - acquisition service
 * @returns the accepted job or an error response
 */
async function handleStart(ctx: StartCtx, service: ModelDownloadService,): Promise<Response> {
  if (!ctx.body) {
    return failure("request body is required", "invalid",);
  }

  const request: ModelDownloadRequest = ctx.body;
  const result = await withPermissionAuth(ctx, "admin.system", () => service.start(request,),);
  if (result instanceof Response) { return result; }
  return result.ok ? jsonResponse(result.job, HttpStatus.Accepted,) : failure(result.error, result.code,);
}

/**
 * @param ctx - request context carrying the job id
 * @param service - acquisition service
 * @returns the job or an error response
 */
async function handleGet(ctx: IdCtx, service: ModelDownloadService,): Promise<Response> {
  const id = ctx.params?.["id"] ?? "";
  const result = await withPermissionAuth(ctx, "admin.system", () => service.get(id,),);
  if (result instanceof Response) { return result; }
  return result.ok ? jsonResponse(result.job,) : failure(result.error, result.code,);
}

/**
 * @param ctx - request context
 * @param service - acquisition service
 * @returns every known job
 */
async function handleList(ctx: Ctx, service: ModelDownloadService,): Promise<Response> {
  const result = await withPermissionAuth(ctx, "admin.system", () => ({ jobs: service.list(), }),);
  return result instanceof Response ? result : jsonResponse(result,);
}

/**
 * @param ctx - request context carrying the job id
 * @param service - acquisition service
 * @returns the cancelled job or an error response
 */
async function handleCancel(ctx: IdCtx, service: ModelDownloadService,): Promise<Response> {
  const id = ctx.params?.["id"] ?? "";
  const result = await withPermissionAuth(ctx, "admin.system", () => service.cancel(id,),);
  if (result instanceof Response) { return result; }
  return result.ok ? jsonResponse(result.job,) : failure(result.error, result.code,);
}

const ERROR_RESPONSES = {
  400: ErrorResponse,
  401: ErrorResponse,
  403: ErrorResponse,
  409: ErrorResponse,
  422: ErrorResponse,
  502: ErrorResponse,
  503: ErrorResponse,
};

/**
 * Admin model-download plugin.
 * @param opts - database, config and optional seams plus governance hooks
 * @param prefix - mount prefix; the app passes "/api/v1"
 * @returns the Elysia plugin
 */
export function modelDownloadRoutes(opts: ModelDownloadRouteOpts, prefix = "/api/v1",) {
  const service = createModelDownloadService(opts,);
  const hooks = {
    ...(opts.beforeHandle ? { beforeHandle: opts.beforeHandle, } : {}),
    ...(opts.afterHandle ? { afterHandle: opts.afterHandle, } : {}),
  };

  return new Elysia({ name: "admin-model-download", },)
    .post(
      `${prefix}/admin/model-downloads/plan`,
      (ctx,) => handlePlan(ctx as unknown as PlanCtx, service,),
      {
        body: AdminModelDownloadPlanBody,
        response: { 200: AdminModelDownloadPlanResponse, ...ERROR_RESPONSES, },
        detail: {
          summary: "Plan a model download into a ComfyUI folder",
          description:
            "Dry run: resolves the ComfyUI folder for the role, lists the repo files from the chosen source with sizes and SHA-256, checks free disk space and attaches the cached llmfit verdict. Source must be enabled in generation.localModels.sources (default: huggingface); disabled or unknown sources return 400 invalid with no fallback. honkbox's managed plan is preferred when honkbox hosts the repo.",
          tags: ["Admin", "Models",],
        },
        ...hooks,
      },
    )
    .post(
      `${prefix}/admin/model-downloads`,
      (ctx,) => handleStart(ctx as unknown as StartCtx, service,),
      {
        body: AdminModelDownloadStartBody,
        response: { 200: AdminModelDownloadJobResponse, 202: AdminModelDownloadJobResponse, ...ERROR_RESPONSES, },
        detail: {
          summary: "Start a model download",
          description:
            "Runs the planned download in the background: temp file per file, SHA-256 and size enforcement, then an atomic rename. Poll the job id for progress; DELETE cancels.",
          tags: ["Admin", "Models",],
        },
        ...hooks,
      },
    )
    .get(
      `${prefix}/admin/model-downloads`,
      (ctx,) => handleList(ctx as unknown as Ctx, service,),
      {
        response: { 200: AdminModelDownloadJobsResponse, 401: ErrorResponse, 403: ErrorResponse, },
        detail: {
          summary: "List model download jobs",
          tags: ["Admin", "Models",],
        },
        ...hooks,
      },
    )
    .get(
      `${prefix}/admin/model-downloads/:id`,
      (ctx,) => handleGet(ctx as unknown as IdCtx, service,),
      {
        response: { 200: AdminModelDownloadJobResponse, 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse, },
        detail: {
          summary: "Poll one model download job",
          tags: ["Admin", "Models",],
        },
        ...hooks,
      },
    )
    .delete(
      `${prefix}/admin/model-downloads/:id`,
      (ctx,) => handleCancel(ctx as unknown as IdCtx, service,),
      {
        response: {
          200: AdminModelDownloadJobResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          502: ErrorResponse,
        },
        detail: {
          summary: "Cancel a model download job",
          tags: ["Admin", "Models",],
        },
        ...hooks,
      },
    );
}
