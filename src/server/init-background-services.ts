// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Config, } from "../config/schema/config";
import type { Db, } from "../db/index";
import { ensureAudioProviders, } from "../generation/audio/engine";
import type { Logger, } from "../logger/types";
import { setRegexTelemetryEnabled, } from "../regex/telemetry";
import { flushRegexTelemetry, } from "../regex/telemetry-flush";
import type { ServerExternalManager, } from "../services/server-external-manager";
import { loadTelemetryConfig, } from "../telemetry/config";
import { initAutoStartServers, type InitJob, } from "./init-auto-start";

/** Handle for the background services started by {@link initBackgroundServices}. */
export type { InitJob, };

export interface BackgroundServicesHandle {
  /** Clear background timers so no flush writes land after teardown. */
  stop(): void;
}

/**
 * Run non-blocking background initialization: character-template seeding and
 * auto-start of external AI servers (llama.cpp, llama-swap, sd.cpp).
 *
 * Returns once every background job has settled (success or failure — errors
 * are logged, never thrown, so startup is resilient to optional components).
 * @param database
 * @param config
 * @param logger
 * @param serverManager
 * @returns {Promise<BackgroundServicesHandle>} handle that clears the background timers.
 */
export async function initBackgroundServices(
  database: Db,
  config: Config,
  logger: Logger,
  serverManager: ServerExternalManager,
): Promise<BackgroundServicesHandle> {
  const initJobs: InitJob[] = [];

  // Seed character templates from config (idempotent)
  if (config.characters.enabled) {
    initJobs.push({
      name: "character-templates",
      promise: (async () => {
        const { seedCharacterTemplates, mergeCharacterTemplates, } = await import("../characters/seed");
        const { CHARACTERS_DEFAULTS, } = await import("../config/sections/characters");

        // Use character templates from template loader (configs/templates/character.yaml)
        // Merge built-in defaults with template-loaded characters
        const templateCharacters = config.templates.character.templates;
        const mergedTemplates = mergeCharacterTemplates(
          CHARACTERS_DEFAULTS.templates,
          templateCharacters,
        );

        const mergedConfig = { ...config.characters, templates: mergedTemplates, };
        const result = await seedCharacterTemplates(database, mergedConfig, null, config.assets.uploadDir,);
        if (result.created > 0) {
          logger.info("character templates seeded", {
            module: "server",
            created: result.created,
            skipped: result.skipped,
          },);
        }

        if (result.errors.length > 0) {
          logger.warn("character template seeding had errors", { module: "server", errors: result.errors, },);
        }
      })(),
    },);
  }

  // Seed item templates from config (idempotent)
  if (config.items.enabled) {
    initJobs.push({
      name: "item-templates",
      promise: (async () => {
        const { mergeItemTemplates, seedItemTemplates, } = await import("../items/seed");
        const { ITEMS_DEFAULTS, } = await import("../config/sections/items");

        // Merge built-in defaults with user config templates
        const mergedConfig = {
          ...config.items,
          templates: mergeItemTemplates(ITEMS_DEFAULTS.templates, config.items.templates,),
        };

        const result = await seedItemTemplates(database, mergedConfig,);
        if (result.created > 0) {
          logger.info("item templates seeded", {
            module: "server",
            created: result.created,
            skipped: result.skipped,
          },);
        }

        if (result.errors.length > 0) {
          logger.warn("item template seeding had errors", { module: "server", errors: result.errors, },);
        }
      })(),
    },);
  }

  // Auto-start external AI servers (llama.cpp, llama-swap, sd.cpp,
  // honkbox, comfyui) in background — extracted to ./init-auto-start.
  await initAutoStartServers(database, config, logger, serverManager, initJobs,);

  // Opt-in regex precision counters (TELEMETRY_REGEX_PRECISION=1)
  let flushTimer: ReturnType<typeof setInterval> | undefined;
  if (loadTelemetryConfig().regexPrecision) {
    setRegexTelemetryEnabled(true,);
    flushTimer = setInterval(() => {
      void flushRegexTelemetry(database,).catch((error: unknown,) => {
        logger.warn("regex telemetry flush failed", { module: "server", error: String(error,), },);
      },);
    }, 60_000,);

    flushTimer.unref();
  }

  // Resolve all background init before proceeding to rest
  const results = await Promise.allSettled(initJobs.map((job,) => job.promise),);
  results.forEach((result, index,) => {
    if (result.status !== "rejected") { return; }
    const job = initJobs[index];
    logger.error(
      "background init failed",
      result.reason instanceof Error ? result.reason : new Error(String(result.reason,),),
      { module: "server", job: job?.name ?? "unknown", },
    );
  },);

  // Audio providers resolve the shared Honkbox endpoint (stored + autoStart).
  // After auto-start settles, register from the cached probe only so boot
  // never waits on a fresh network probe.
  try {
    await ensureAudioProviders({ config, database, cacheOnly: true, },);
  } catch (error) {
    logger.warn("audio provider registration failed", { module: "server", error: String(error,), },);
  }

  return {
    stop() {
      if (flushTimer === undefined) { return; }
      clearInterval(flushTimer,);
      flushTimer = undefined;
    },
  };
}
