// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Health / list-models dispatchers (Anthropic) ─────────
//
// Threaded with an explicit `state` handle, mirroring the openai-compatible
// provider's dispatcher structure.

import { safeResponseJson, } from "../../../utils";
import { makeHealthCheckDispatch, } from "../health-check";
import type { ModelInfo, } from "../types";
import { fetchRaw, handleErrorResponse, } from "./http";
import type { AnthropicModelsResponse, AnthropicState, } from "./types";

/**
 * @param state
 * @returns {Promise<ModelInfo[]>}
 */
export async function listModelsDispatch(state: AnthropicState,): Promise<ModelInfo[]> {
  const url = new URL(`${state.baseUrl}/v1/models`,);
  const response = await fetchRaw(state, url.href, undefined, undefined,);

  if (!response.ok) {
    await handleErrorResponse(response,);
  }

  const data = (await safeResponseJson(response,)) as AnthropicModelsResponse;
  if (data === null) { throw new Error("Malformed JSON response",); }
  return data.data
    ? Array.from(data.data, (m,) => ({
      id: m.id,
      raw: m,
    }),)
    : [];
}

/**
 * @param state
 * @returns {Promise<{ status: "ok" | "degraded" | "down"; model?: string | undefined; latencyMs?: number | undefined; error?: string | undefined; }>}
 */
export const healthCheckDispatch = makeHealthCheckDispatch(listModelsDispatch,);
