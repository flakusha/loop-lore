// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Honkbox auto-start and boot-time capability seeding jobs.
 * Extracted from ./init-auto-start to keep external-server scheduling cohesive.
 */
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
import type { Logger, } from "../logger/types";
import type { ServerExternalManager, } from "../services/server-external-manager";
import type { InitJob, } from "./init-auto-start";

type HonkboxAutoStartCfg = NonNullable<NonNullable<Config["generation"]["autoStart"]>["honkbox"]>;
type DiscoveredHonkboxModels = Extract<Awaited<ReturnType<typeof discoverHonkboxModels>>, { ok: true }>;

/**
 * Seed DB `model_capabilities` from one discovery read (boot-time snapshot
 * only, no refresh; later provider-health scans refresh it).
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

/** Schedule the honkbox auto-start job (discovery + provider registration + probe). */
export function scheduleHonkboxAutoStart(
  database: Db,
  config: Config,
  honkboxCfg: HonkboxAutoStartCfg,
  logger: Logger,
  serverManager: ServerExternalManager,
  initJobs: InitJob[],
): void {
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

/** Seed capabilities once at boot for a configured, non-auto-started honkbox. */
export function scheduleHonkboxSeed(
  database: Db,
  config: Config,
  logger: Logger,
  initJobs: InitJob[],
): void {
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
