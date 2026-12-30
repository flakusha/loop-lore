// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 276
// Cohesive auto-start scheduling: every external-server job is pushed onto the shared initJobs list in one place.

// init-auto-start.ts — auto-start scheduling for external AI servers
// (llama.cpp, llama-swap, sd.cpp, honkbox, standalone ComfyUI), extracted
// from init-background-services.ts for the 250-line size budget. Every job
// is pushed onto the shared initJobs list; errors are logged, never thrown.

import { upsertModelCapabilities, } from "../admin/model-capabilities";
import type { Config, } from "../config/schema/config";
import type { Db, } from "../db/index";
import { OpenAiCompatibleProvider, registerProvider, } from "../generation";
import { circuitBreaker, } from "../generation/providers/circuit-breaker";
import type { ModelInfo, } from "../generation/providers/types";
import {
  getHonkboxCapabilities,
  HONKBOX_FEATURE_KEYS,
  isHonkboxFeatureEnabled,
} from "../integrations/honkbox/capabilities";
import { resolveHonkboxEndpoint, } from "../integrations/honkbox/endpoint";
import { discoverHonkboxModels, honkboxModelLimits, } from "../integrations/honkbox/models";
import { bootLlamaServerRouter, } from "../integrations/llama-server/boot";
import { readEffectiveLlamaSwapConfig, } from "../llm/llama-swap-effective-config";
import type { Logger, } from "../logger/types";
import type { ServerExternalManager, } from "../services/server-external-manager";

/** One pending background job collected by the boot sequence. */
export interface InitJob {
  name: string;
  promise: Promise<void>;
}

/** Discovered model rows eligible for the boot capability seed. */
type DiscoveredHonkboxModels = Extract<Awaited<ReturnType<typeof discoverHonkboxModels>>, { ok: true }>;

/**
 * Seed DB `model_capabilities` from one discovery read (boot-time snapshot
 * only, no refresh; later provider-health scans refresh it).
 * @param database - app database
 * @param logger - boot logger
 * @param models - discovered honkbox models
 */
async function seedHonkboxCapabilities(
  database: Db,
  logger: Logger,
  models: DiscoveredHonkboxModels["models"],
): Promise<void> {
  try {
    await upsertModelCapabilities(
      database,
      "honkbox",
      models.map((model,): ModelInfo => {
        const modalities = [
          ...(model.modality?.input ?? []),
          ...(model.modality?.output ?? []),
        ];

        return {
          id: model.id,
          ...(model.contextLength !== undefined ? { contextWindow: model.contextLength, } : {}),
          ...(model.maxOutput !== undefined ? { maxOutput: model.maxOutput, } : {}),
          ...(modalities.length > 0 ? { modalities, } : {}),
        };
      },),
    );
  } catch (error) {
    logger.warn("honkbox model capabilities seed failed", {
      module: "server",
      detail: error instanceof Error ? error.message : String(error,),
    },);
  }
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
            registerProvider(
              name,
              new OpenAiCompatibleProvider({
                name,
                label: "Auto-started llama-swap",
                baseUrl: `http://127.0.0.1:${instance.port}/v1`,
                model: name,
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

            config.generation.defaultModels[name] ??= name;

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
    const port = honkboxCfg.port ?? 9010;
    // Discovery seeds from the auto-started instance; warn by name when the
    // configured provider endpoint points at a different port.
    const providerBaseUrl = config.generation.providers?.openaiCompatible?.find(
      (provider,) => provider.name === "honkbox",
    )?.baseUrl;

    if (providerBaseUrl) {
      try {
        const url = new URL(providerBaseUrl,);
        const providerPort = url.port ? Number(url.port,) : (url.protocol === "https:" ? 443 : 80);
        if (providerPort !== port) {
          logger.warn("honkbox autoStart port disagrees with provider baseUrl port", {
            module: "server",
            autoStartPort: port,
            providerPort,
          },);
        }
      } catch {
        // Unparsable baseUrl: endpoint resolution reports it elsewhere.
      }
    }

    logger.info("auto-starting honkbox", { module: "server", port, },);
    initJobs.push({
      name: "honkbox",
      promise: (async () => {
        const instance = await serverManager.startHonkbox({ ...honkboxCfg, port, },);
        if (!instance) {
          logger.warn("honkbox auto-start failed or skipped", { module: "server", },);
          return;
        }

        // Discover the catalog once at setup; failures keep the configured
        // fallback model and never unregister the provider.
        const baseUrl = `http://127.0.0.1:${instance.port}/v1`;
        const discovery = await discoverHonkboxModels(
          baseUrl,
          honkboxCfg.apiKey,
        );

        if (discovery.ok) {
          logger.info("honkbox models discovered", { module: "server", count: discovery.models.length, },);
          await seedHonkboxCapabilities(database, logger, discovery.models,);
        } else {
          logger.warn("honkbox model discovery failed — using configured model", {
            module: "server",
            reason: discovery.reason,
            detail: discovery.detail,
          },);
        }

        const models = discovery.ok ? honkboxModelLimits(discovery.models,) : {};

        // Supplemental provider: unlike llama.cpp, this never hijacks
        // generation.defaultProvider / defaultModels.
        registerProvider(
          "honkbox",
          new OpenAiCompatibleProvider({
            name: "honkbox",
            label: "Auto-started honkbox",
            baseUrl,
            model: "local-chat",
            timeout: 60_000,
            retries: 2,
            allowUserApiKey: false,
            ...(honkboxCfg.apiKey ? { apiKey: honkboxCfg.apiKey, } : {}),
            models,
          },),
        );

        circuitBreaker.register("honkbox",);

        // Probe capabilities at setup — never assumed. A failed probe
        // does NOT unregister the provider; honkbox features degrade off.
        const probe = await getHonkboxCapabilities({
          baseUrl,
          ...(honkboxCfg.apiKey ? { apiKey: honkboxCfg.apiKey, } : {}),
        },);

        if (probe.ok) {
          const features = HONKBOX_FEATURE_KEYS.filter((key,) => isHonkboxFeatureEnabled(probe, key,));
          logger.info("honkbox capabilities probed", {
            module: "server",
            supported: probe.supported,
            features,
          },);
        } else {
          logger.warn("honkbox capabilities probe failed — provider stays registered", {
            module: "server",
            reason: probe.reason,
            detail: probe.detail,
          },);
        }
      })(),
    },);
  }

  if (honkboxCfg && !honkboxCfg.enabled) {
    // Configured non-auto-start honkbox: same one-shot DB capability seed at
    // boot (no provider registration here — the configured provider owns it).
    initJobs.push({
      name: "honkbox-seed",
      promise: (async () => {
        const endpoint = await resolveHonkboxEndpoint({ config, database, },).catch(() => undefined);
        if (!endpoint?.baseUrl) { return; }
        const discovery = await discoverHonkboxModels(endpoint.baseUrl, endpoint.apiKey,);
        if (discovery.ok) {
          logger.info("honkbox models discovered (configured endpoint)", {
            module: "server",
            count: discovery.models.length,
          },);

          await seedHonkboxCapabilities(database, logger, discovery.models,);
        } else {
          logger.warn("honkbox model discovery failed for configured endpoint", {
            module: "server",
            reason: discovery.reason,
            detail: discovery.detail,
          },);
        }
      })(),
    },);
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
