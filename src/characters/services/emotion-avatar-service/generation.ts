// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/characters/services/emotion-avatar-service/generation.ts — Batch generation logic

import type { Kysely, } from "kysely";
import { unlinkAsset, } from "../../../assets/service";
import { loadConfig, } from "../../../config/load";
import { pickSdProvider, } from "../../../config/schema";
import type { ImageProviderConfig, } from "../../../config/schema";
import type { EmotionEntry, } from "../../../config/sections/templates";
import { EmotionType, } from "../../../db/enums";
import { AssetLinkEntity, } from "../../../db/enums-content";
import type { DB, } from "../../../db/schema";
import { pickStoredSdCppProvider, } from "../../../generation/image-engine/sdcpp-pick";
import type { MattingProvider, } from "../../../generation/matting/types";
import { getLogger, } from "../../../logger";
import { validateProviderUrl, } from "../../../utils/url-validation";
import type { AvatarService, } from "../avatar-service";
import { emitJobProgress, jobProgress, } from "./job-events";
import { findRecordedBaseSeed, recordBatchFinish, recordBatchStart, } from "./job-records";
import { INVALID_SEED_MESSAGE, isValidSeed, randomBaseSeed, slotSeed, } from "./seed";
import type { BatchGenerationJob, GenerateEmotionAvatarsOpts, } from "./types";

/**
 * Minimal structural handle onto the owning service, threading the state the
 * generation logic needs (`db`, `avatarService`, `resolveEmotionPromptModifier`).
 */
export interface GenerationDispatchHandle {
  db: Kysely<DB>;
  avatarService: AvatarService;
  resolveEmotionPromptModifier(emotion: EmotionType, avatarEmotions?: Record<string, EmotionEntry>,): string;
  generateEmotionAvatar(opts: GenerateEmotionAvatarOpts,): Promise<{ avatarId: string; assetId: string }>;
}

/**
 * Options for generating a single emotion avatar variant.
 */
export interface GenerateEmotionAvatarOpts {
  actorId: string;
  emotion: EmotionType;
  sdConfig: ImageProviderConfig;
  uploadDir: string;
  /** Opt-in perceptual hash for the persisted variant (config `assets.perceptualHash`). */
  perceptualHash?: boolean;
  promptPrefix?: string;
  negativePrompt?: string;
  baseAvatarId?: string;
  fallbackMode?: "generation" | "none";
  avatarEmotions?: Record<string, EmotionEntry>;
  /** When set, opaque generated sprites are auto-enqueued for matting. */
  mattingProvider?: MattingProvider;
  /** Outfit scope: the created avatar variant's outfit FK + prompt slot. */
  outfitId?: string;
  /** Provider seed for this slot; omitted = provider-chosen noise. */
  seed?: number;
}

/**
 * Delete prior variants for one (emotion, outfit scope) slot, keeping the
 * freshly generated avatar. Outfit-scoped regen isolation: a re-roll of
 * angry-in-armor deletes only angry-in-armor rows — angry-in-court-dress
 * and other emotions of the same outfit are never touched.
 *
 * Exported as the unit that owns slot-replace isolation (behavior-pinned
 * by outfit-scope tests).
 * @param svc
 * @param opts
 * @param opts.actorId
 * @param opts.emotion
 * @param opts.outfitId - undefined = outfitless (base) slot
 * @param opts.exceptAvatarId - the surviving fresh variant
 * @returns void
 */
export async function deleteOutfitEmotionVariants(
  svc: GenerationDispatchHandle,
  opts: { actorId: string; emotion: string; outfitId?: string; exceptAvatarId: string },
): Promise<void> {
  const avatars = await svc.avatarService.getAvatars(opts.actorId,);
  const targets = avatars.filter((avatar,) =>
    avatar.id !== opts.exceptAvatarId &&
    avatar.tags.emotion?.toLowerCase() === opts.emotion.toLowerCase() &&
    (avatar.outfitId ?? undefined) === opts.outfitId
  );
  // Transactional slot replace: delete all prior variants for this exact
  // (emotion, outfit) slot in one commit so a failure cannot leave a
  // half-replaced slot.

  await svc.db.transaction().execute(async (trx,) => {
    if (targets.length > 0) {
      await trx.deleteFrom("character_avatars",)
        .where("id", "in", targets.map((avatar,) => avatar.id),)
        .execute();
    }

    for (const avatar of targets) {
      await unlinkAsset({
        database: trx,
        assetId: avatar.assetId,
        entityType: AssetLinkEntity.Actor,
        entityId: avatar.actorId,
      },);
    }
  },);
}

/**
 * Resolve the base seed a batch runs under: an explicit seed wins, then the
 * last recorded base when the caller asks to reuse it, then a fresh random
 * base.
 * @param svc
 * @param opts
 * @returns The base seed the batch runs under.
 */
async function resolveBaseSeed(
  svc: GenerationDispatchHandle,
  opts: GenerateEmotionAvatarsOpts,
): Promise<number> {
  if (opts.seed !== undefined) {
    if (!isValidSeed(opts.seed,)) { throw new Error(INVALID_SEED_MESSAGE,); }
    return opts.seed;
  }

  if (opts.seedStrategy === "reuse") {
    const recorded = await findRecordedBaseSeed(svc.db, opts.actorId, opts.outfitId,);
    if (recorded !== undefined) { return recorded; }
  }

  return randomBaseSeed();
}

/**
 * Run the batch generation job.
 *
 * Generates images for each emotion sequentially to avoid
 * overwhelming the image generation provider.
 * @param svc
 * @param job
 * @param opts
 * @returns void
 * @throws {Error}
 * @throws {Error}
 */
export async function runBatchGeneration(
  svc: GenerationDispatchHandle,
  job: BatchGenerationJob,
  opts: GenerateEmotionAvatarsOpts,
): Promise<void> {
  // Validate provider config BEFORE recording the start: a throw here leaves
  // no row behind, so the gallery can never misread a stillborn batch as
  // in-flight work.
  const config = loadConfig();
  // Stored-setup fallback: when no config-file generation provider exists, a
  // healthy stored sd.cpp setup serves the batch (probe-gated with the same
  // discovery gate the generation failover path uses).
  const sdConfig = opts.imageProvider ??
    pickSdProvider(config.generation.providers.sd, "generate",) ??
    await pickStoredSdCppProvider(svc.db, "generate",);

  // Config-driven per-emotion intent/asset map consumed by prompt building.
  const avatarEmotions = config.templates.avatar.emotions;

  if (!sdConfig) {
    throw new Error("No image generation provider configured",);
  }

  const validated = validateProviderUrl(sdConfig.baseUrl,);
  if (!validated.ok) {
    throw new Error(`Invalid image provider URL: ${validated.error}`,);
  }

  // Seed discipline: ONE base seed per batch, unless the caller pinned one
  // or asked to reuse the last recorded base. Every slot derives its
  // provider seed from the base, so the batch reproduces as a whole.
  const baseSeed = await resolveBaseSeed(svc, opts,);
  job.seed = baseSeed;

  job.status = "running";
  await recordBatchStart(svc.db, job, opts,);

  const uploadDir = opts.uploadDir ?? config.assets.uploadDir;
  const fallbackMode = config.generation.emotionAvatar?.fallbackMode ?? "generation";

  // Log fallback mode for monitoring
  getLogger().info(
    "Emotion avatar batch generation started",
    {
      jobId: job.id,
      actorId: opts.actorId,
      emotions: job.results.length,
      fallbackMode,
      hasPromptPrefix: !!opts.promptPrefix,
      hasBaseAvatar: !!opts.baseAvatarId,
    },
  );

  for (const result of job.results) {
    // Status can change to "cancelled" via cancelJob() at runtime
    if ((job.status as string) === "cancelled") {
      job.completedAt = new Date().toISOString();
      await recordBatchFinish(svc.db, job,);
      emitJobProgress(jobProgress(job,),);
      return;
    }

    result.status = "generating";
    // Slot seed = batch base + the emotion's stable ordinal.
    result.seed = slotSeed(baseSeed, result.emotion,);

    try {
      const generated = await svc.generateEmotionAvatar({
        actorId: opts.actorId,
        emotion: result.emotion,
        sdConfig,
        uploadDir,
        perceptualHash: config.assets.perceptualHash,
        promptPrefix: opts.promptPrefix,
        negativePrompt: opts.negativePrompt,
        baseAvatarId: opts.baseAvatarId,
        fallbackMode,
        avatarEmotions,
        mattingProvider: opts.mattingProvider,
        outfitId: opts.outfitId,
        seed: result.seed,
      },);

      // Replace mode: drop prior variants for this exact (emotion, outfit)
      // slot AFTER the new one landed — failed re-rolls keep the old
      // variant, and sibling outfits are never in scope.
      if (opts.replace) {
        await deleteOutfitEmotionVariants(svc, {
          actorId: opts.actorId,
          emotion: result.emotion,
          outfitId: opts.outfitId,
          exceptAvatarId: generated.avatarId,
        },);
      }

      result.avatarId = generated.avatarId;
      result.assetId = generated.assetId;
      result.status = "completed";
    } catch (error) {
      result.status = "failed";
      result.error = String(error,);
      getLogger().error(
        "Failed to generate emotion avatar",
        error instanceof Error ? error : new Error(String(error,),),
        { jobId: job.id, emotion: result.emotion, },
      );
    }

    emitJobProgress(jobProgress(job,),);
  }

  job.status = job.results.every((r,) => r.status === "completed") ? "completed" : "failed";
  job.completedAt = new Date().toISOString();
  await recordBatchFinish(svc.db, job,);
  emitJobProgress(jobProgress(job,),);
}
