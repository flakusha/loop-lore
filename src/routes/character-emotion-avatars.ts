// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 263
// Single route table for emotion-avatar CRUD + image serving; response maps added by the 2026-12-25 wave.

/**
 * Character Emotion Avatars Routes
 *
 * API endpoints for emotion avatar batch generation and management.
 * Exposes the EmotionAvatarService for character-specific emotion variants.
 */
import { Elysia, t, } from "elysia";
import { AvatarService, } from "../characters/services/avatar-service";
import { EmotionAvatarInputError, EmotionAvatarService, } from "../characters/services/emotion-avatar-service";
import { resolveEmotionCatalog, } from "../characters/services/emotion-avatar-service/emotions";
import { INVALID_SEED_MESSAGE, isValidSeed, } from "../characters/services/emotion-avatar-service/seed";
import { EmotionType, } from "../db/enums";
import { getLogger, } from "../logger";
import {
  EmotionAvatarActorParams,
  ErrorResponse,
  RegenerateEmotionAvatarsBody,
} from "../validation/schemas";
import { type ActorAccessContext, requireOwnedActor, } from "./actor-auth";
import {
  emotionJobNotFoundResponse,
  HttpStatus,
  internalError,
  jsonCreated,
  jsonError,
  jsonResponse,
  withUserAuth,
} from "./http-utils";

import { serializeJobForClient, } from "./character-emotion-avatars-jobs";
import { handleJobStream, } from "./character-emotion-avatars-stream";
import { validateEmotionsParam, } from "./character-emotions/emotion-request";
import { type HandlerOpts, requestAuth, } from "./http-utils/handler-context";

/** Module-scoped child logger for unexpected route failures. */
const log = () => getLogger().child({ module: "character-emotion-avatars", },);

/**
 * Character Emotion Avatars Routes
 *
 * API endpoints for emotion avatar batch generation and management.
 * Exposes the EmotionAvatarService for character-specific emotion variants.
 */

/**
 * Map the endpoint's seedStrategy string onto the service option.
 * @param value - The raw request value.
 * @returns "reuse" when the caller asked to reuse the recorded base seed.
 */
function seedStrategyOf(value: string | undefined,): "reuse" | undefined {
  return value === "reuse" ? "reuse" : undefined;
}

type OwnedJob = {
  actorId: string;
  jobId: string;
  job: NonNullable<ReturnType<EmotionAvatarService["getJobStatus"]>>;
};

/**
 * Resolve the caller-owned actor and one of its jobs from the path params.
 * requireOwnedActor only proves ownership of the actor in the PATH; the job
 * carries its own actor, so a mismatch is an IDOR attempt and maps to 404
 * before any destructive call runs.
 * @returns the owned job, or a ready-to-return error Response
 */
async function ownedJob(
  ctx: ActorAccessContext & { params: { actorId: string; jobId: string } },
  database: HandlerOpts["database"],
  service: EmotionAvatarService,
): Promise<OwnedJob | Response> {
  const access = await requireOwnedActor(ctx, database,);
  if (access instanceof Response) { return access; }
  const { actorId, } = access;

  const { jobId, } = ctx.params;
  const job = service.getJobStatus(jobId as any,);
  if (!job || job.actorId !== actorId) {
    return emotionJobNotFoundResponse(requestAuth(ctx,).t,);
  }

  return { actorId, jobId, job, };
}

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { actors: { ":actorId": { ...; }; }; }; } & ... 4 more ... & { ...; }, { ...; }, { ...; }>}
 */
export function characterEmotionAvatarsRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;
  const emotionAvatarService = new EmotionAvatarService(database,);
  const avatarService = new AvatarService(database,);

  return new Elysia({ name: "character-emotion-avatars", },)
    // ── List batch generation jobs ────────────────────────────────
    .get(`${prefix}/actors/:actorId/emotion-avatars/jobs`, async (ctx,) => {
      const access = await requireOwnedActor(ctx, database,);
      if (access instanceof Response) { return access; }
      const { actorId, } = access;

      const jobs = emotionAvatarService.listJobs(actorId,);
      return jsonResponse(jobs.map((job,) => serializeJobForClient(job,)),);
    }, {
      response: {
        200: t.Any(),
        401: ErrorResponse,
        404: ErrorResponse,
      },
    },)
    // ── Get specific job status ───────────────────────────────────
    .get(`${prefix}/actors/:actorId/emotion-avatars/jobs/:jobId`, async (ctx,) => {
      const owned = await ownedJob(ctx, database, emotionAvatarService,);
      if (owned instanceof Response) { return owned; }

      return jsonResponse(serializeJobForClient(owned.job,),);
    }, {
      response: {
        200: t.Any(),
        401: ErrorResponse,
        404: ErrorResponse,
      },
    },)
    // ── Stream job progress over SSE ────────────────────────────
    .get(`${prefix}/actors/:actorId/emotion-avatars/jobs/:jobId/stream`, async (ctx,) => {
      const owned = await ownedJob(ctx, database, emotionAvatarService,);
      if (owned instanceof Response) { return owned; }

      return handleJobStream(owned.job,);
    }, {
      response: {
        200: t.Any(),
        401: ErrorResponse,
        404: ErrorResponse,
      },
    },)
    // ── Cancel a running job ──────────────────────────────────────
    .post(`${prefix}/actors/:actorId/emotion-avatars/jobs/:jobId/cancel`, async (ctx,) => {
      // ownedJob rejects a foreign job before the destructive cancelJob runs.
      const owned = await ownedJob(ctx, database, emotionAvatarService,);
      if (owned instanceof Response) { return owned; }

      const cancelled = emotionAvatarService.cancelJob(owned.jobId as any,);
      if (!cancelled) {
        return jsonError({
          message: requestAuth(ctx,).t?.("characters.emotionJobAlreadyCompleted",) ??
            "Job not found or already completed",
          status: HttpStatus.NotFound,
        },);
      }

      return jsonResponse({ ok: true, cancelled: true, },);
    }, {
      response: {
        200: t.Any(),
        401: ErrorResponse,
        404: ErrorResponse,
      },
    },)
    // ── Start batch generation ───────────────────────────────────
    .post(`${prefix}/actors/:actorId/emotion-avatars`, async (ctx,) => {
      const access = await requireOwnedActor(ctx, database,);
      if (access instanceof Response) { return access; }
      const { actorId, } = access;

      const body = ctx.body as Record<string, unknown>;

      const baseAvatarId = body.baseAvatarId as string | undefined;
      const emotionsParam = body.emotions as string[] | undefined;
      const promptPrefix = body.promptPrefix as string | undefined;
      const negativePrompt = body.negativePrompt as string | undefined;
      const seed = body.seed as number | undefined;
      const seedStrategy = seedStrategyOf(body.seedStrategy as string | undefined,);

      if (!baseAvatarId) {
        return jsonError({ message: "baseAvatarId is required", status: HttpStatus.BadRequest, },);
      }

      if (seed !== undefined && !isValidSeed(seed,)) {
        return jsonError({ message: INVALID_SEED_MESSAGE, status: HttpStatus.BadRequest, },);
      }

      // Validate emotions if provided
      const emotionsError = validateEmotionsParam(emotionsParam,);
      if (emotionsError) { return emotionsError; }

      const emotions = emotionsParam ? emotionsParam as EmotionType[] : undefined;

      try {
        const jobId = await emotionAvatarService.startBatchGeneration({
          actorId,
          baseAvatarId,
          emotions,
          promptPrefix,
          negativePrompt,
          seed,
          seedStrategy,
        },);

        return jsonCreated({ jobId, },);
      } catch (error) {
        if (error instanceof EmotionAvatarInputError) {
          return jsonError({ message: error.message, status: HttpStatus.BadRequest, },);
        }

        return internalError(log(), "Failed to start emotion avatar generation", error,);
      }
    }, {
      response: {
        201: t.Object({ jobId: t.String(), },),
        400: ErrorResponse,
        401: ErrorResponse,
        404: ErrorResponse,
        500: ErrorResponse,
      },
    },)
    // ── Start actor-level regeneration (base/outfitless slots) ────
    .post(`${prefix}/actors/:actorId/emotion-avatars/regenerate`, async (ctx,) => {
      const access = await requireOwnedActor(ctx, database,);
      if (access instanceof Response) { return access; }
      const { actorId, } = access;

      const body = ctx.body as {
        emotions?: string[];
        /** "reuse" re-runs the batch under the last recorded base seed. */
        seedStrategy?: string;
        /** Explicit base seed for the batch; omitted = random or recorded. */
        seed?: number;
        replace: "slot" | "append";
        baseAvatarId?: string;
      };

      const emotionsParam = body.emotions;
      const emotionsError = validateEmotionsParam(emotionsParam,);
      if (emotionsError) { return emotionsError; }

      // Re-roll derives from an existing avatar: explicit base, else the
      // actor's primary avatar.
      let baseAvatarId = body.baseAvatarId;
      if (!baseAvatarId) {
        const avatars = await avatarService.getAvatars(actorId,);
        baseAvatarId = avatars.find((a,) => a.isPrimary)?.id;
      }

      if (!baseAvatarId) {
        return jsonError({ message: "baseAvatarId is required", status: HttpStatus.BadRequest, },);
      }

      // Slot replace re-points the emotion→avatar binding for the generated
      // (emotion, outfitless) slots and cleans up the old asset only after
      // the new variant lands; append leaves existing bindings untouched.
      // outfitId stays undefined — this endpoint never touches outfit slots.
      try {
        const jobId = await emotionAvatarService.startBatchGeneration({
          actorId,
          baseAvatarId,
          emotions: emotionsParam && emotionsParam.length > 0
            ? emotionsParam as EmotionType[]
            : undefined,
          replace: body.replace === "slot" ? true : undefined,
          seed: body.seed,
          seedStrategy: seedStrategyOf(body.seedStrategy,),
        },);

        return jsonCreated({ jobId, },);
      } catch (error) {
        if (error instanceof EmotionAvatarInputError) {
          return jsonError({ message: error.message, status: HttpStatus.BadRequest, },);
        }

        return internalError(log(), "Failed to start emotion avatar regeneration", error,);
      }
    }, {
      params: EmotionAvatarActorParams,
      body: RegenerateEmotionAvatarsBody,
      response: {
        201: t.Object({ jobId: t.String(), },),
        400: ErrorResponse,
        401: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
        500: ErrorResponse,
      },
      detail: {
        summary: "Regenerate emotion avatars",
        description: "Re-roll base (outfitless) emotion slots without any wardrobe item. " +
          "replace=slot re-points each emotion binding and cleans up the old asset; " +
          "append adds variants without unbinding. Omitted emotions = full batch.",
        tags: ["Characters",],
      },
    },)
    // ── Get emotion prompt modifier ──────────────────────────────
    .get(`${prefix}/emotions/prompt-modifier/:emotion`, (ctx,) =>
      withUserAuth(ctx, async (_userId,) => {
        const { emotion, } = ctx.params as { emotion: string };
        const validEmotions = Object.values(EmotionType,) as string[];
        if (!validEmotions.includes(emotion,)) {
          return jsonError({ message: `Invalid emotion: ${emotion}`, status: HttpStatus.BadRequest, },);
        }

        const modifier = emotionAvatarService.getEmotionPromptModifier(emotion as EmotionType,);
        return jsonResponse({ emotion, modifier, },);
      },), {
      response: {
        200: t.Any(),
        400: ErrorResponse,
        401: ErrorResponse,
      },
    },)
    // ── List available emotion types ───────────────────────────
    .get(`${prefix}/emotions/types`, (ctx,) =>
      withUserAuth(ctx, async (_userId,) => {
        const emotions = Array.from(Object.values(EmotionType,), (emotion,) => ({
          value: emotion,
          displayName: emotion.charAt(0,).toUpperCase() + emotion.slice(1,),
        }),);

        return jsonResponse(emotions,);
      },), {
      response: {
        200: t.Any(),
        401: ErrorResponse,
      },
    },)
    // ── Get built-in emotion catalog ────────────────────────────
    .get(
      `${prefix}/emotions/catalog`,
      (ctx,) => withUserAuth(ctx, async (_userId,) => jsonResponse(resolveEmotionCatalog(),),),
      {
        response: {
          200: t.Any(),
          401: ErrorResponse,
        },
      },
    );
}
