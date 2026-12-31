// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 276
// Cohesive auto-start scheduling: every external-server job is pushed onto the shared initJobs list in one place.

// init-auto-start.ts — auto-start scheduling for external AI servers
// (llama.cpp, llama-swap, sd.cpp, honkbox, standalone ComfyUI), extracted
// from init-background-services.ts for the 250-line size budget. Every job
// is pushed onto the shared initJobs list; errors are logged, never thrown.

import type { Config, } from "../config/schema/config";
import type { Db, } from "../db/index";
import { OpenAiCompatibleProvider, registerProvider, } from "../generation";
import { circuitBreaker, } from "../generation/providers/circuit-breaker";
import { bootLlamaServerRouter, } from "../integrations/llama-server/boot";
import {
  readConfiguredLlamaSwapModels,
  readEffectiveLlamaSwapConfig,
} from "../llm/llama-swap-effective-config";
import type { Logger, } from "../logger/types";
import type { ServerExternalManager, } from "../services/server-external-manager";
import { scheduleHonkboxAutoStart, scheduleHonkboxSeed, } from "./init-auto-start-honkbox";

/** One pending background job collected by the boot sequence. */
export interface InitJob {
  name: string;
  promise: Promise<void>;
}

/**
 * Schedule auto-start of every enabled external AI server onto `initJobs`.
 * @param database - app database (llama-swap effective-config reads)
 * @param config - resolved app config
 * @param logger - boot logger
 * @param serverManager - the external-server manager
 * @param initJobs - job list the boot sequence awaits
 */
export async function initAutoStartServers(
  database: Db,
  config: Config,
  logger: Logger,
  serverManager: ServerExternalManager,
  initJobs: InitJob[],
): Promise<void> {
  // Auto-start external AI servers (llama.cpp, sd.cpp) in background
  const autoStart = config.generation.autoStart;
  if (!autoStart) {
    logger.debug("autoStart not configured — skipping external server launch", { module: "server", },);
    return;
  }

  const llamaCppCfg = autoStart?.llamaCpp;
  if (llamaCppCfg?.enabled) {
    logger.info("auto-starting llama.cpp", { module: "server", port: llamaCppCfg.port, },);
    initJobs.push({
      name: "llama.cpp",
      promise: (async () => {
        const instance = await serverManager.startLlamaCpp(llamaCppCfg,);
        if (instance) {
          const name = llamaCppCfg.alias || "llama";
          // Router mode has no configured model: discovery supplies limits and
          // capabilities; failures warn and keep the provider registered.
          const routerBoot = llamaCppCfg.modelPath?.trim()
            ? { models: {}, firstModelId: null, }
            : await bootLlamaServerRouter({ database, logger, providerName: name, port: instance.port, },);

          registerProvider(
            name,
            new OpenAiCompatibleProvider({
              name,
              label: "Auto-started llama.cpp",
              baseUrl: `http://127.0.0.1:${instance.port}/v1`,
              model: name,
              timeout: 30_000,
              retries: 3,
              allowUserApiKey: false,
              models: routerBoot.models,
            },),
          );

          circuitBreaker.register(name,);

          if (!config.generation.defaultProvider) {
            config.generation.defaultProvider = name;
          }

          config.generation.defaultModels[name] ??= routerBoot.firstModelId ?? name;
        }
      })(),
    },);
  }

  const llamaSwapFileCfg = autoStart?.llamaSwap;
  if (llamaSwapFileCfg) {
    const llamaSwapCfg = await readEffectiveLlamaSwapConfig(database, llamaSwapFileCfg,);
    if (llamaSwapCfg?.enabled) {
      logger.info("auto-starting llama-swap", {
        module: "server",
        configPath: llamaSwapCfg.configPath,
      },);

      initJobs.push({
        name: "llama-swap",
        promise: (async () => {
          const instance = await serverManager.startLlamaSwap({
            configPath: llamaSwapCfg.configPath,
            listenPort: llamaSwapCfg.listenPort,
            binaryPath: llamaSwapCfg.binaryPath,
          },);

          if (instance) {
            const name = "llama-swap";
            const configured = await readConfiguredLlamaSwapModels(llamaSwapCfg.configPath,);
            const model = configured[0] ?? name;
            registerProvider(
              name,
              new OpenAiCompatibleProvider({
                name,
                label: "Auto-started llama-swap",
                baseUrl: `http://127.0.0.1:${instance.port}/v1`,
                model,
                timeout: 30_000,
                retries: 3,
                allowUserApiKey: false,
                models: {},
              },),
            );

            circuitBreaker.register(name,);

            if (!config.generation.defaultProvider) {
              config.generation.defaultProvider = name;
            }

            config.generation.defaultModels[name] ??= model;

            logger.info(`llama-swap ready → http://127.0.0.1:${instance.port}`,);
          } else {
            logger.warn("llama-swap auto-start failed or skipped", { module: "server", },);
          }
        })(),
      },);
    }
  }

  const sdCppCfg = autoStart?.sdCpp;
  if (sdCppCfg?.enabled) {
    logger.info("auto-starting sd-cpp", { module: "server", port: sdCppCfg.port, },);
    initJobs.push({
      name: "sd.cpp",
      promise: (async () => {
        const instance = await serverManager.startSdCpp(sdCppCfg,);
        if (!instance) {
          logger.warn("sd-cpp auto-start failed or skipped", { module: "server", },);
        }
      })(),
    },);
  }

  const honkboxCfg = autoStart?.honkbox;
  if (honkboxCfg?.enabled) {
    scheduleHonkboxAutoStart(database, config, honkboxCfg, logger, serverManager, initJobs,);
  } else if (honkboxCfg) {
    scheduleHonkboxSeed(database, config, logger, initJobs,);
  }

  const comfyuiCfg = autoStart?.comfyui;
  if (comfyuiCfg?.enabled) {
    logger.info("auto-starting standalone ComfyUI", {
      module: "server",
      baseUrl: comfyuiCfg.baseUrl ?? "http://127.0.0.1:8188",
    },);

    initJobs.push({
      name: "comfyui",
      promise: (async () => {
        const instance = await serverManager.startComfyUI(comfyuiCfg,);
        if (!instance) {
          logger.warn("ComfyUI auto-start failed or skipped", { module: "server", },);
        }
      })(),
    },);
  }
}
