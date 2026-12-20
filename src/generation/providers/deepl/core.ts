// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Core generation dispatchers (DeepL) ───────────────────
//
// Threaded with an explicit `state` handle, mirroring the anthropic
// provider's dispatcher structure. DeepL has no chat/streaming surface:
// complete() is a translation shim (user content = text, response content
// = translated text, system prompts ignored — source language is left to
// DeepL's detection), and stream() is unsupported.

import type { Config, } from "../../../config/schema";
import { sharedUsageDiscovery, } from "../../routing/usage-discovery";
import { extractTranslateText, } from "../translate-shim";
import type { GenerateRequest, GenerateResponse, } from "../types";
import { ProviderError, } from "../types";
import { fetchWithRetry, } from "./http";
import type { DeepLState, DeepLTranslateResponse, } from "./types";

/**
 * Normalize a language code into DeepL's `target_lang` form (uppercase,
 * region qualified — e.g. "en-us" → "EN-US", "de" → "DE").
 * @param code
 * @returns {string}
 */
export function normalizeDeepLTarget(code: string,): string {
  return code.trim().toUpperCase();
}

/**
 * Minimal config carrying only the DeepL block the `/v2/usage` fetcher
 * reads, synthesized from the provider state (this seam has no Config
 * handle). The fetcher derives host + auth key from it.
 * @param state
 * @returns {Config}
 */
function deeplUsageCfg(state: DeepLState,): Config {
  return {
    generation: {
      providers: {
        deepl: {
          name: state.name ?? "",
          label: "DeepL",
          authKey: state.apiKey ?? "",
          freeTier: state.baseUrl.includes("api-free.deepl.com",),
          model: state.defaultModel,
          timeout: state.timeout,
          retries: state.retries,
          allowUserApiKey: false,
        },
      },
    },
  } as unknown as Config;
}

/**
 * @param state
 * @param req
 * @throws {ProviderError} When no target language or no text is present
 * @returns {Promise<GenerateResponse>}
 */
export async function completeDispatch(
  state: DeepLState,
  req: GenerateRequest,
): Promise<GenerateResponse> {
  const requested = req.model || state.defaultModel;
  if (!requested) {
    throw new ProviderError(
      "DeepL translate requires a target language (request model)",
      undefined,
      400,
      false,
    );
  }

  const text = extractTranslateText(req,);
  if (!text) {
    throw new ProviderError(
      "DeepL translate requires user message text",
      undefined,
      400,
      false,
    );
  }

  // Quota gate (never-blocker for unknown data): kick background
  // `/v2/usage` population, then fail fast only when a known
  // characters-remaining reading cannot cover this text. Characters
  // billed = source text length (the single `text` entry sent below).
  // A per-request BYO key bills a different account than the instance
  // snapshot describes, so it skips the gate entirely.
  if (state.name && !req.apiKey) {
    sharedUsageDiscovery.refreshInBackground(state.name, { cfg: deeplUsageCfg(state,), },);
    const remaining = sharedUsageDiscovery.peek(state.name,)?.tokensRemaining;

    if (remaining !== undefined && remaining < text.length) {
      throw new ProviderError(
        `DeepL request failed (456): character quota exhausted (${remaining} characters remaining, ${text.length} needed)`,
        undefined,
        456,
        false,
      );
    }
  }

  const url = `${state.baseUrl}/v2/translate`;
  const data = (await fetchWithRetry(
    state,
    url,
    { text: [text,], target_lang: normalizeDeepLTarget(requested,), },
    req.signal,
    req.apiKey,
  )) as DeepLTranslateResponse;

  const content = (data.translations ?? []).map((t,) => t.text).join("",);
  return {
    content,
    finishReason: "stop",
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, },
  };
}

/**
 * DeepL offers no streaming surface.
 * @param state
 * @param _req
 * @throws {ProviderError} Always — streaming is unsupported (501)
 * @returns {Promise<GenerateResponse>}
 */
export async function streamDispatch(
  state: DeepLState,
  _req: GenerateRequest,
): Promise<GenerateResponse> {
  throw new ProviderError(
    `Provider ${state.baseUrl} (deepl) does not support streaming`,
    undefined,
    501,
    false,
  );
}
