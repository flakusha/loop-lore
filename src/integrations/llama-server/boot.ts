// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Boot-time llama-server router discovery seeding.
 *
 * Extracted from init-auto-start.ts to keep that scheduler inside its code
 * budget. Router mode has no configured model: discovery supplies the provider
 * model limits and the capability seed. A failed probe warns and returns empty
 * limits so the caller still registers the provider.
 */

import { upsertModelCapabilities, } from "../../admin/model-capabilities";
import type { ModelLimits, } from "../../config/schema";
import type { Db, } from "../../db/index";
import type { ModelInfo, } from "../../generation/providers/types";
import type { Logger, } from "../../logger/types";
import { discoverLlamaServerRouter, llamaServerModelLimits, type LlamaServerModelRecord, } from "./discovery";

/** Inputs for one boot-time router discovery seed. */
export interface LlamaServerRouterBootOptions {
  database: Db;
  logger: Logger;
  providerName: string;
  /** Auto-started llama-server port (provider base URL is `/v1`-inclusive). */
  port: number;
}

/** Seeded provider data derived from one router discovery read. */
export interface LlamaServerRouterBootResult {
  /** Provider model limits keyed by discovered model id; empty on failure. */
  models: Record<string, ModelLimits>;
  /** First discovered model id, when any model was reported. */
  firstModelId: string | null;
}

function capabilityModels(models: readonly LlamaServerModelRecord[],): ModelInfo[] {
  return models.map((model,) => {
    const modalities = [
      ...new Set([
        ...(model.architecture?.inputModalities ?? []),
        ...(model.architecture?.outputModalities ?? []),
      ],),
    ];

    return {
      id: model.id,
      ...(model.contextLength !== undefined ? { contextWindow: model.contextLength, } : {}),
      ...(model.ownedBy !== undefined ? { ownedBy: model.ownedBy, } : {}),
      ...(modalities.length > 0 ? { modalities, } : {}),
    };
  },);
}

/**
 * Discover the auto-started llama-server router, seed `model_capabilities`,
 * and derive provider model limits. Never throws.
 * @param options - database, logger, provider name and port
 * @returns provider model limits and the first discovered model id
 */
export async function bootLlamaServerRouter(
  options: LlamaServerRouterBootOptions,
): Promise<LlamaServerRouterBootResult> {
  const discovery = await discoverLlamaServerRouter(`http://127.0.0.1:${options.port}/v1`,);
  if (!discovery.ok) {
    options.logger.warn("llama.cpp router model discovery failed — provider stays registered", {
      module: "server",
      reason: discovery.reason,
      detail: discovery.detail,
    },);

    return { models: {}, firstModelId: null, };
  }

  options.logger.info("llama.cpp router models discovered", {
    module: "server",
    count: discovery.info.models.length,
  },);

  try {
    await upsertModelCapabilities(
      options.database,
      options.providerName,
      capabilityModels(discovery.info.models,),
    );
  } catch (error) {
    options.logger.warn("llama.cpp router model capabilities seed failed", {
      module: "server",
      detail: error instanceof Error ? error.message : String(error,),
    },);
  }

  return {
    models: llamaServerModelLimits(discovery.info.models,),
    firstModelId: discovery.info.models[0]?.id ?? null,
  };
}
