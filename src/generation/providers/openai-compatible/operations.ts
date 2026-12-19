// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Health / list-models dispatchers ─────────────────────
//
// Extracted from the `OpenAiCompatibleProvider` class body. Threaded with an
// Explicit `state` handle (the class's private fields).

import { asError, safeResponseJson, } from "../../../utils";
import type { ModelInfo, } from "../types";
import { fetchRaw, handleErrorResponse, } from "./http";
import { modelInfoFromOpenAi, } from "./metadata";
import type { OpenAiCompatibleState, } from "./types";

/**
 * @param state
 * @returns {Promise<ModelInfo[]>}
 */
export async function listModelsDispatch(state: OpenAiCompatibleState,): Promise<ModelInfo[]> {
  const url = new URL(`${state.baseUrl}/models`,);
  const response = await fetchRaw(state, url.href, undefined, undefined,);

  if (!response.ok) {
    await handleErrorResponse(response,);
  }

  const data = (await safeResponseJson(response,)) as { data?: Record<string, unknown>[] };
  if (data === null) {
    throw new Error("Malformed JSON response",);
  }

  if (!data.data) { return []; }

  // Honkbox catalogs mix LLMs with SD/LoRA/etc entries. Only LLMs may answer
  // chat and pass this provider's health probe; generic servers omit `kind`.
  // Lemonade-style catalogs omit `kind` and carry `labels` instead: entries
  // with a string `labels` array must include "chat" (embedding/image/tts
  // entries would otherwise pollute chat discovery). Label-less entries keep
  // the kind rule unchanged.
  const chatEntries = data.data.filter((m,) => {
    if (!(m.kind === undefined || m.kind === null || m.kind === "llm")) { return false; }
    if (Array.isArray(m.labels,) && m.labels.every((l,) => typeof l === "string")) {
      return m.labels.includes("chat",);
    }

    return true;
  },);

  return Array.from(chatEntries, (m,) => modelInfoFromOpenAi(m,),);
}

/**
 * @param state
 * @returns {Promise<{ status: "ok" | "degraded" | "down"; model?: string | undefined; latencyMs?: number | undefined; error?: string | undefined; }>}
 */
export async function healthCheckDispatch(state: OpenAiCompatibleState,): Promise<{
  status: "ok" | "degraded" | "down";
  model?: string;
  latencyMs?: number;
  error?: string;
}> {
  const start = Date.now();
  try {
    const models = await listModelsDispatch(state,);
    const latencyMs = Date.now() - start;
    return {
      status: models.length > 0 ? "ok" : "degraded",
      model: models[0]?.id,
      latencyMs,
    };
  } catch (error) {
    return {
      status: "down",
      error: asError(error,).message,
      latencyMs: Date.now() - start,
    };
  }
}
