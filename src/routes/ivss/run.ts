// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * IVSS fragment run route — starts one render and, for retakes, mints a
 * signed asset URL for ComfyUI boxes that cannot read the local upload dir.
 */
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import { resolveSignedUrlSecret, signAssetUrl, } from "../../assets/signed-url";
import type { Config, VideoProviderConfig, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import type {
  IvssComfyClient,
  IvssHonkboxOffload,
  IvssRunDispatch,
  IvssWorkflowLoader,
} from "../../generation/ivss/run-pipeline";
import {
  HonkboxVideoOffloadError,
  IvssStatusError,
  startIvssFragmentRun,
} from "../../generation/ivss/run-pipeline";
import { createComfyUIClient, } from "../../generation/providers/comfyui-client-factory";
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
const log = createLogger().child({ module: "ivss-run-routes", },);

/** Declared statuses the run pipeline may safely surface verbatim (static domain messages). */
const ALLOWED_RUN_STATUSES: Set<number> = new Set([
  HttpStatus.Forbidden,
  HttpStatus.NotFound,
  HttpStatus.UnprocessableEntity,
],);

/**
 * Reject fragments outside the caller's scenarios.
 * @param opts - database, fragment id and caller id
 * @returns null when owned, an error response otherwise
 */
async function foreignFragment(opts: {
  database: Kysely<DB>;
  fragmentId: string;
  userId: string;
},): Promise<Response | null> {
  const fragment = await opts.database.selectFrom("scenario_fragments",)
    .select("scene_id",).where("id", "=", opts.fragmentId,).executeTakeFirst();

  if (!fragment) { return jsonError("IVSS fragment not found", HttpStatus.NotFound,); }

  const owner = await opts.database.selectFrom("scenario_scenes",)
    .innerJoin("scenarios", "scenarios.id", "scenario_scenes.scenario_id",)
    .select("scenarios.owner_id",)
    .where("scenario_scenes.id", "=", fragment.scene_id,).executeTakeFirst();

  if (!owner) { return jsonError("IVSS fragment not found", HttpStatus.NotFound,); }
  if (owner.owner_id !== opts.userId) {
    return jsonError("IVSS fragment is not owned by the caller", HttpStatus.Forbidden,);
  }

  return null;
}

/**
 * @param opts - config, database, upload dir and injectable run seams
 * @returns Elysia plugin exposing the fragment run endpoint
 */
export function ivssRunRoutes(opts: {
  config: Config;
  database: Kysely<DB>;
  uploadDir: string;
  prefix?: string;
  createClient?: (video: VideoProviderConfig,) => IvssComfyClient;
  /** Explicit honkbox adapter; the pipeline falls back to its fail-closed stub. */
  honkboxOffloadAdapter?: IvssHonkboxOffload;
  loadWorkflow?: IvssWorkflowLoader;
  dispatch?: IvssRunDispatch;
},) {
  const prefix = opts.prefix ?? "/api/v1";
  const providers = opts.config.generation?.providers?.video ?? [];

  return new Elysia({ name: "ivss-run", },)
    .post(`${prefix}/ivss/fragments/:id/run`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }

      const denied = await foreignFragment({
        database: opts.database,
        fragmentId: ctx.params.id,
        userId,
      },);

      if (denied) { return denied; }

      const video = providers.find((provider,) => provider.apiFamily === "comfyui");
      // Only an explicit request opt-in may select honkbox; the default never switches.
      const honkboxSelected = ctx.body.videoBackend === "honkbox" || ctx.body.honkboxOffload === true;
      if (!video && !honkboxSelected) {
        return jsonError("No ComfyUI video provider configured", HttpStatus.ServiceUnavailable,);
      }

      if (honkboxSelected && !opts.honkboxOffloadAdapter) {
        return jsonError({
          message: "honkbox has no video job route in the landed contract; live offload is unavailable",
          status: HttpStatus.ServiceUnavailable,
          data: { error: HonkboxVideoOffloadError.name, },
        },);
      }

      const resumeFromFragmentId = ctx.body.resumeFromFragmentId;
      let assetUrl: ((assetId: string,) => Promise<string>) | undefined;
      if (resumeFromFragmentId) {
        const secret = resolveSignedUrlSecret(
          opts.config.assets.signedUrlSecret,
          opts.config.auth.jwtSecret,
        );

        if (!secret) {
          return jsonError("Signed asset URLs are not configured", HttpStatus.Forbidden,);
        }

        const origin = new URL(ctx.request.url,).origin;
        assetUrl = async (assetId,) => {
          const signed = await signAssetUrl({
            secret,
            assetId,
            ownerId: userId,
            action: "raw",
            expiresInSeconds: opts.config.assets.signedUrlExpirySeconds ?? 900,
          },);

          return `${origin}/api/assets/${assetId}/raw?expires=${signed.expiresAt}&sig=${signed.token}`;
        };
      }

      try {
        const client = video
          ? (opts.createClient ? opts.createClient(video,) : createComfyUIClient(video,))
          : undefined;

        const handle = await startIvssFragmentRun({
          database: opts.database,
          uploadDir: opts.uploadDir,
          ownerId: userId,
          fragmentId: ctx.params.id,
          ...(client ? { client, } : {}),
          videoBackend: honkboxSelected ? "honkbox" : "comfyui",
          ...(opts.honkboxOffloadAdapter
            ? { honkboxOffload: opts.honkboxOffloadAdapter, }
            : {}),
          providers: [...providers,],
          timeoutMs: video?.generationTimeout ?? 300_000,
          ...(resumeFromFragmentId ? { resumeFromFragmentId, } : {}),
          ...(assetUrl ? { assetUrl, } : {}),
          ...(opts.loadWorkflow ? { loadWorkflow: opts.loadWorkflow, } : {}),
          ...(opts.dispatch ? { dispatch: opts.dispatch, } : {}),
        },);

        // Defensive only: the run pipeline's `done` never rejects after claim.
        handle.done.then(() => undefined, () => undefined,);
        return jsonResponse({
          jobId: handle.jobId,
          fragmentId: handle.fragmentId,
          status: "pending",
        }, HttpStatus.Accepted,);
      } catch (error) {
        if (error instanceof HonkboxVideoOffloadError) {
          return jsonError({
            message: error.message,
            status: HttpStatus.ServiceUnavailable,
            data: { error: error.name, },
          },);
        }

        if (error instanceof IvssStatusError && ALLOWED_RUN_STATUSES.has(error.status,)) {
          return jsonError(error.message, error.status as HttpStatusCode,);
        }

        return internalError(log, "IVSS fragment run failed", error,);
      }
    }, {
      body: t.Object({
        resumeFromFragmentId: t.Optional(t.String({ minLength: 1, },),),
        videoBackend: t.Optional(
          t.Union([t.Literal("comfyui",), t.Literal("honkbox",),],),
        ),
        honkboxOffload: t.Optional(t.Boolean(),),
      },),
      response: {
        202: SuccessResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
        500: ErrorResponse,
        503: ErrorResponse,
      },
    },);
}
