// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Emotion Avatar Batch Generation Service
 *
 * Generates emotion-specific avatar variants for characters.
 * Triggered from character options menu (not automatic).
 *
 * Given a base character avatar, generates variants for different
 * emotional states using the image generation pipeline.
 * Results are stored as linked assets with emotion labels.
 *
 * The concrete generation logic lives in isolated dispatcher modules
 * (generation, emotions, job-store) threaded with a structural handle. The
 * job store is in-memory and persists for the server lifetime. `EmotionAvatarService`
 * remains a class because consumers instantiate it via `new`.
 */
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import { loadConfig, } from "../../../config/load";
import type { EmotionEntry, } from "../../../config/sections/templates";
import type { EmotionType, } from "../../../db/enums";
import { getDatabase, } from "../../../db/index";
import type { DB, } from "../../../db/schema";
import { resolveMattingProviderWithProbe, } from "../../../generation/matting";
import { getLogger, } from "../../../logger";
import { AvatarService, } from "../avatar-service";
import {
  DEFAULT_EMOTIONS,
  getEmotionPromptModifier as getEmotionPromptModifierDispatch,
  resolveEmotionPromptModifier as resolveEmotionPromptModifierDispatch,
} from "./emotions";
import { runBatchGeneration, } from "./generation";
import type { GenerateEmotionAvatarOpts, } from "./generation";
import {
  cancelJob as cancelJobDispatch,
  createJob,
  getJob,
  listJobs as listJobsDispatch,
  storeJob,
} from "./job-store";
import { generateEmotionAvatar as generateEmotionAvatarDispatch, } from "./single-generation";
import type {
  BatchGenerationJob,
  BatchJobId,
  GenerateEmotionAvatarsOpts,
} from "./types";

export type {
  BatchGenerationJob,
  BatchJobId,
  EmotionGenerationResult,
  GenerateEmotionAvatarsOpts,
} from "./types";

/**
 * Expected domain rejection from `startBatchGeneration`: the caller named a
 * base avatar that does not exist or is owned by another actor. Routes map
 * only this type to a curated 400; every other throw is a server failure.
 */
export class EmotionAvatarInputError extends Error {
  constructor(message: string,) {
    super(message,);
    this.name = "EmotionAvatarInputError";
  }
}

/**
 * Emotion Avatar Batch Generation Service
 *
 * Generates emotion-specific avatar variants for characters.
 * All generation is triggered explicitly from the character options menu.
 */
export class EmotionAvatarService {
  private readonly db: Kysely<DB>;
  private readonly avatarService: AvatarService;

  /**
   * @param db
   */
  constructor(db?: Kysely<DB>,) {
    this.db = db ?? getDatabase();
    this.avatarService = new AvatarService(this.db,);
  }

  /**
   * Start batch generation of emotion avatars.
   *
   * This is called from the character options menu — NOT automatically
   * after avatar addition.
   * @param opts - Generation options
   * @returns Batch job ID for tracking
   * @throws {EmotionAvatarInputError} the base avatar is missing, or belongs to a different actor than `opts.actorId`
   */
  async startBatchGeneration(opts: GenerateEmotionAvatarsOpts,): Promise<BatchJobId> {
    const jobId = randomUUID() as BatchJobId;
    // An empty list means "no subset" (the caller sends the full default
    // set), not "generate nothing" — an empty batch would report completed
    // without producing a single avatar.
    const emotions = opts.emotions?.length ? opts.emotions : DEFAULT_EMOTIONS;

    // Verify base avatar exists
    const baseAvatar = await this.avatarService.getAvatar(opts.baseAvatarId,);
    if (!baseAvatar) {
      throw new EmotionAvatarInputError(`Base avatar ${opts.baseAvatarId} not found`,);
    }

    if (baseAvatar.actorId !== opts.actorId) {
      throw new EmotionAvatarInputError(`Base avatar does not belong to actor ${opts.actorId}`,);
    }

    // Initialize job
    const job = createJob({
      id: jobId,
      actorId: opts.actorId,
      baseAvatarId: opts.baseAvatarId,
      emotions,
    },);

    storeJob(job,);

    // Start generation in background (non-blocking)
    void (async () => {
      try {
        // Auto-matting: an explicitly passed provider wins; otherwise resolve
        // From `generation.matting`. Section absent / backend "none" /
        // autoEnqueue false → no provider, raw assets stay usable.
        const matting = loadConfig().generation.matting;
        const mattingEnabled = matting ? matting.autoEnqueue !== false : false;
        const mattingProvider = opts.mattingProvider ??
          (mattingEnabled ? await resolveMattingProviderWithProbe(loadConfig(), undefined, this.db,) : null) ??
          undefined;

        await runBatchGeneration(
          {
            db: this.db,
            avatarService: this.avatarService,
            resolveEmotionPromptModifier: (emotion, avatarEmotions,) =>
              this.resolveEmotionPromptModifier(emotion, avatarEmotions,),
            generateEmotionAvatar: (genOpts,) => this.generateEmotionAvatar(genOpts,),
          },
          job,
          { ...opts, mattingProvider, },
        );
      } catch (error) {
        getLogger().error(
          "Batch emotion avatar generation failed",
          error instanceof Error ? error : new Error(String(error,),),
          { jobId: job.id, },
        );

        job.status = "failed";
        job.error = String(error,);
        job.completedAt = new Date().toISOString();
      }
    })();

    return jobId;
  }

  /**
   * Get status of a batch generation job.
   * @param jobId - Batch job ID
   * @returns Job status or undefined if not found
   */
  getJobStatus(jobId: BatchJobId,): BatchGenerationJob | undefined {
    return getJob(jobId,);
  }

  /**
   * Cancel a running batch generation job.
   * @param jobId - Batch job ID
   * @returns true if cancelled, false if not found or already completed
   */
  cancelJob(jobId: BatchJobId,): boolean {
    return cancelJobDispatch(jobId,);
  }

  /**
   * List all batch jobs for an actor.
   * @param actorId - Character actor ID
   * @returns List of jobs
   */
  listJobs(actorId: string,): BatchGenerationJob[] {
    return listJobsDispatch(actorId,);
  }

  /**
   * Get emotion prompt modifier for a given emotion.
   * @param emotion - Emotion type
   * @returns Prompt modifier string
   */
  getEmotionPromptModifier(emotion: EmotionType,): string {
    return getEmotionPromptModifierDispatch(emotion,);
  }

  /**
   * Resolve the generation prompt modifier for an emotion, preferring the
   * config-driven per-emotion intent description
   * (config.templates.avatar.emotions — keyed by lowercase emotion name) over
   * the built-in EMOTION_PROMPT_MODIFIERS table. This is what consumes the
   * avatar emotion asset map the generation path previously ignored.
   * @param emotion - Emotion type being generated
   * @param avatarEmotions - Optional config emotion map (lowercase keys)
   * @returns Prompt modifier string
   */
  resolveEmotionPromptModifier(emotion: EmotionType, avatarEmotions?: Record<string, EmotionEntry>,): string {
    return resolveEmotionPromptModifierDispatch(emotion, avatarEmotions,);
  }

  /**
   * Generate a single emotion avatar variant.
   * @param opts - Generation options
   * @param opts.actorId
   * @param opts.emotion
   * @param opts.sdConfig
   * @param opts.uploadDir
   * @param opts.promptPrefix
   * @param opts.negativePrompt
   * @param opts.baseAvatarId
   * @param opts.fallbackMode
   * @param opts.avatarEmotions
   * @returns Generated avatar ID and linked asset ID
   */
  private async generateEmotionAvatar(
    opts: GenerateEmotionAvatarOpts,
  ): Promise<{ avatarId: string; assetId: string }> {
    return generateEmotionAvatarDispatch({
      db: this.db,
      avatarService: this.avatarService,
      resolveEmotionPromptModifier: (emotion, avatarEmotions,) =>
        this.resolveEmotionPromptModifier(emotion, avatarEmotions,),
      generateEmotionAvatar: (genOpts,) => this.generateEmotionAvatar(genOpts,),
    }, opts,);
  }
}
