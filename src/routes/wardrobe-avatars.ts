// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Outfit-scoped avatar routes: batch/single generation for one outfit,
 * plus context-aware (outfit, emotion) resolution — selection v2.
 *
 * Authz: actor ownership on every route (404 for non-owners). The outfit
 * must be visible to the actor (personal item or world template).
 */
import { Elysia, t, } from "elysia";
import { AvatarService, } from "../characters/services/avatar-service";
import { EmotionAvatarInputError, EmotionAvatarService, } from "../characters/services/emotion-avatar-service";
import { resolveOutfit, } from "../characters/services/wardrobe/resolve";
import { EmotionType, } from "../db/enums";
import { getLogger, } from "../logger";
import {
  ErrorResponse,
  OutfitGenerateBody,
  OutfitGenerateSingleBody,
  OutfitResolveBody,
  WardrobeActorParams,
  WardrobeItemParams,
} from "../validation/schemas";
import type { HandlerOpts, } from "./actor-auth";
import { requireOwnedActor, } from "./actor-auth";
import { HttpStatus, internalError, jsonCreated, jsonError, jsonResponse, } from "./http-utils";
import type { OwnedWardrobeItem, } from "./wardrobe-item-auth";
import { requireOwnedWardrobeItem, } from "./wardrobe-item-auth";

/** Module-scoped child logger for unexpected route failures. */
const log = () => getLogger().child({ module: "wardrobe-avatars", },);

/** 4xx contract shared by the batch and single outfit-generation routes. */
const OutfitGenerateResponses = {
  201: t.Object({ jobId: t.String(), },),
  400: ErrorResponse,
  401: ErrorResponse,
  404: ErrorResponse,
  422: ErrorResponse,
  500: ErrorResponse,
};

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { actors: { ":actorId": { ...; }; }; }; } & ... 2 more ... & { ...; }, { ...; }, { ...; }>}
 */
export function wardrobeAvatarRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;
  const emotionAvatars = new EmotionAvatarService(database,);
  const avatars = new AvatarService(database,);

  return new Elysia({ name: "wardrobe-avatars", },)
    // ── Outfit-scoped batch generation ────────────────────────────

    .post(`${prefix}/actors/:actorId/wardrobe/:itemId/emotion-avatars`, async (ctx,) => {
      const owned = await requireOwnedWardrobeItem(ctx, opts,);
      if (owned instanceof Response) { return owned; }
      const { base_avatar_id, emotions, prompt_prefix, negative_prompt, replace, seed, } = ctx.body;
      const invalid = (emotions as string[] | undefined)?.find((e: string,) => !isEmotion(e,));
      if (invalid) {
        return jsonError({ message: `Invalid emotion: ${invalid}`, status: HttpStatus.BadRequest, },);
      }

      return startGenerationJob(emotionAvatars, owned, {
        baseAvatarId: base_avatar_id,
        emotions: emotions as EmotionType[] | undefined,
        promptPrefix: prompt_prefix,
        negativePrompt: negative_prompt,
        replace,
        seed,
      },);
    }, {
      params: WardrobeItemParams,
      body: OutfitGenerateBody,
      response: OutfitGenerateResponses,
      detail: {
        summary: "Generate outfit emotion avatars",
        description:
          "Start outfit-scoped batch generation (emotion × outfit). With replace, re-rolls only this outfit's slots.",
        tags: ["Wardrobe",],
      },
    },)
    // ── Single-slot (emotion, outfit) generation ──────────────────

    .post(`${prefix}/actors/:actorId/wardrobe/:itemId/emotion-avatars/single`, async (ctx,) => {
      const owned = await requireOwnedWardrobeItem(ctx, opts,);
      if (owned instanceof Response) { return owned; }
      const { base_avatar_id, emotion, prompt_prefix, negative_prompt, replace, seed, } = ctx.body;
      if (!isEmotion(emotion,)) {
        return jsonError({ message: `Invalid emotion: ${emotion}`, status: HttpStatus.BadRequest, },);
      }

      // A single-slot call is a re-roll by default: it replaces only THIS
      // (emotion, outfit) slot — sibling slots/outfits are untouched.
      return startGenerationJob(emotionAvatars, owned, {
        baseAvatarId: base_avatar_id,
        emotions: [emotion as EmotionType,],
        promptPrefix: prompt_prefix,
        negativePrompt: negative_prompt,
        replace: replace ?? true,
        seed,
      },);
    }, {
      params: WardrobeItemParams,
      body: OutfitGenerateSingleBody,
      response: OutfitGenerateResponses,
      detail: {
        summary: "Generate one outfit emotion avatar",
        description: "Re-roll a single (emotion, outfit) slot; other slots and outfits are untouched.",
        tags: ["Wardrobe",],
      },
    },)
    // ── Context resolution (outfit + avatar) ──────────────────────

    .post(`${prefix}/actors/:actorId/outfit-resolve`, async (ctx,) => {
      const owned = await requireOwnedActor(ctx, database,);
      if (owned instanceof Response) { return owned; }
      const { actorId, } = owned;
      const body = ctx.body;
      const outfit = await resolveOutfit(database, {
        actorId,
        chatId: body.chatId,
        worldId: body.worldId,
        locationId: body.locationId,
      },);

      const outfitId = body.outfitId !== undefined ? body.outfitId : outfit.outfitId;

      const avatar = await avatars.selectAvatar(actorId, {
        emotion: body.emotion,
        mood: body.mood,
        action: body.action,
        location: body.location,
        time: body.time,
        outfit: body.outfit,
        outfitId,
        chatId: body.chatId,
        locationId: body.locationId,
      }, body.worldId,);

      if (!avatar) {
        return jsonError({ message: "No avatar found", status: HttpStatus.NotFound, },);
      }

      return jsonResponse({
        outfit_id: outfitId,
        source: outfit.source,
        avatar,
      },);
    }, {
      params: WardrobeActorParams,
      body: OutfitResolveBody,
      response: {
        200: t.Any(),
        401: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Resolve outfit and avatar",
        description:
          "Resolve the context outfit (chat > location > default) and select the matching (outfit, emotion) avatar via the v2 ladder.",
        tags: ["Wardrobe",],
      },
    },);
}

/**
 * @param value
 * @returns {boolean} whether value is a known emotion type
 */
function isEmotion(value: string,): boolean {
  return (Object.values(EmotionType,) as string[]).includes(value,);
}

/** Emotion-avatar job request shared by the batch and single-slot routes. */
interface OutfitGenerationRequest {
  baseAvatarId: string;
  emotions?: EmotionType[];
  promptPrefix?: string | null;
  negativePrompt?: string | null;
  replace?: boolean | null;
  /** Explicit base seed for the batch; omitted = a fresh random base. */
  seed?: number;
}

/**
 * Start one outfit-scoped emotion-avatar batch job.
 * @param emotionAvatars
 * @param owned - resolved actor/item ids from `requireOwnedWardrobeItem`
 * @param req
 * @returns 201 with the job id, 400 on a typed input rejection, or a logged 500 otherwise
 */
async function startGenerationJob(
  emotionAvatars: EmotionAvatarService,
  owned: OwnedWardrobeItem,
  req: OutfitGenerationRequest,
): Promise<Response> {
  try {
    const jobId = await emotionAvatars.startBatchGeneration({
      actorId: owned.actorId,
      baseAvatarId: req.baseAvatarId,
      emotions: req.emotions,
      promptPrefix: req.promptPrefix ?? undefined,
      negativePrompt: req.negativePrompt ?? undefined,
      outfitId: owned.itemId,
      replace: req.replace ?? undefined,
      seed: req.seed,
    },);

    return jsonCreated({ jobId, },);
  } catch (error) {
    if (error instanceof EmotionAvatarInputError) {
      return jsonError({ message: error.message, status: HttpStatus.BadRequest, },);
    }

    return internalError(log(), "Failed to start outfit emotion avatar generation", error,);
  }
}
