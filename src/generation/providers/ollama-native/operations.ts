// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Health / list-models / embed dispatchers (Ollama native) ─────
//
// Threaded with an explicit `state` handle, mirroring the openai-compatible
// Provider's dispatcher structure.

import { asError, safeResponseJson, } from "../../../utils";
import type { ModelInfo, } from "../types";
import { fetchRaw, handleErrorResponse, } from "./http";
import type { OllamaEmbedResponse, OllamaNativeState, OllamaTagsResponse, OllamaVersionResponse, } from "./types";

/**
 * @param state
 * @returns {Promise<ModelInfo[]>}
 */
export async function listModelsDispatch(state: OllamaNativeState,): Promise<ModelInfo[]> {
  const url = new URL(`${state.baseUrl}/api/tags`,);
  const response = await fetchRaw(state, url.href, undefined, undefined,);

  if (!response.ok) {
    await handleErrorResponse(response,);
  }

  const data = (await safeResponseJson(response,)) as OllamaTagsResponse;
  if (data === null) { throw new Error("Malformed JSON response",); }
  return data.models
    ? Array.from(data.models, (m,) => ({
      id: m.name ?? m.model ?? "",
      paramSize: m.details?.parameter_size,
      raw: m,
    }),)
    : [];
}

/**
 * @param state
 * @returns {Promise<{ status: "ok" | "degraded" | "down"; model?: string | undefined; latencyMs?: number | undefined; error?: string | undefined; }>}
 */
export async function healthCheckDispatch(state: OllamaNativeState,): Promise<{
  status: "ok" | "degraded" | "down";
  model?: string;
  latencyMs?: number;
  error?: string;
}> {
  const start = Date.now();
  try {
    const url = new URL(`${state.baseUrl}/api/version`,);
    const response = await fetchRaw(state, url.href, undefined, undefined,);

    if (!response.ok) {
      await handleErrorResponse(response,);
    }

    const data = (await safeResponseJson(response,)) as OllamaVersionResponse;
    if (data === null) { throw new Error("Malformed JSON response",); }
    const latencyMs = Date.now() - start;

    let models: ModelInfo[] = [];
    try {
      models = await listModelsDispatch(state,);
    } catch {
      /* degraded — version reachable but tags listing failed */
    }

    return {
      status: models.length > 0 ? "ok" : "degraded",
      model: models[0]?.id,
      latencyMs,
      ...(!data.version && { error: "no version reported", }),
    };
  } catch (error) {
    return {
      status: "down",
      error: asError(error,).message,
      latencyMs: Date.now() - start,
    };
  }
}

/**
 * @param state
 * @param input
 * @param model
 * @returns {Promise<number[][]>}
 */
export async function embedDispatch(
  state: OllamaNativeState,
  input: string | string[],
  model: string,
): Promise<number[][]> {
  const url = new URL(`${state.baseUrl}/api/embed`,);
  const response = await fetchRaw(state, url.href, {
    model,
    input: Array.isArray(input,) ? input : [input,],
  }, undefined,);

  if (!response.ok) {
    await handleErrorResponse(response,);
  }

  const data = (await safeResponseJson(response,)) as OllamaEmbedResponse;
  if (data === null) { throw new Error("Malformed JSON response",); }
  const embeddings = data.embeddings ?? [];
  return Array.isArray(input,) ? embeddings : (embeddings[0] ? [embeddings[0],] : []);
}
