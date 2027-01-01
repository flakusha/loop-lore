// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { jsonError, jsonResponse, requireUserId, } from "../../routes/http-utils";
import { asError, jsonParseOr, } from "../../utils";
import { AnthropicProvider, } from "../providers/anthropic";
import { DeepLProvider, } from "../providers/deepl";
import { GoogleTranslateProvider, } from "../providers/google-translate";
import { makeHealthCheckDispatch, } from "../providers/health-check";
import { LibreTranslateProvider, } from "../providers/libretranslate";
import { OllamaNativeProvider, } from "../providers/ollama-native";
import { OpenAiCompatibleProvider, } from "../providers/openai-compatible";
import { listModelsDispatch, } from "../providers/openai-compatible/operations";
import { resolveProvider, } from "../providers/registry";
import type { LLMProvider, } from "../providers/types";
import { ByoKeyDecryptError, userApiKeyResolver, } from "../providers/user-api-key";
import { assertProbeUrl, ProbeUrlBlockedError, } from "./test-connection-ssrf";

const PROBE_TIMEOUT_MS = 5_000;
const CUSTOM_PROVIDER_NAME = "Custom";

/**
 * @param name
 * @returns true when the reserved Custom provider name is selected
 */
function isCustomProviderName(name: string,): boolean {
  return name.trim().toLowerCase() === CUSTOM_PROVIDER_NAME.toLowerCase();
}

/**
 * @param body
 * @returns validated probe input, or null when invalid
 */
function validateTestConnection(body: unknown,): { provider: string; model?: string } | null {
  if (!body || typeof body !== "object") { return null; }
  const b = body as Record<string, unknown>;
  if (typeof b.provider !== "string" || b.provider.trim() === "") { return null; }
  const model = typeof b.model === "string" && b.model.trim() !== "" ? b.model : undefined;
  return { provider: b.provider.trim(), model, };
}

/**
 * Read the user's saved Custom endpoint from settings.
 * @param database
 * @param userId
 * @returns endpoint string or undefined
 */
async function readUserApiEndpoint(database: Kysely<DB>, userId: string,): Promise<string | undefined> {
  const row = await database
    .selectFrom("users",)
    .select("settings",)
    .where("id", "=", userId,)
    .executeTakeFirst();

  if (!row?.settings) { return undefined; }
  const settings = jsonParseOr<Record<string, unknown>>(row.settings, {},);
  const endpoint = settings.apiEndpoint;
  if (typeof endpoint !== "string") { return undefined; }
  const trimmed = endpoint.trim();
  return trimmed === "" ? undefined : trimmed;
}

/**
 * Probe a validated Custom endpoint using an OpenAI-compatible /models health check.
 * Uses the low-level state path (not BaseProvider construction) so our SSRF guard is the
 * authority for this user-influenced target and no allowlist blocks public hosts.
 * @param endpoint
 * @param apiKey
 * @returns health-check result
 */
async function probeCustomEndpoint(endpoint: string, apiKey: string,): Promise<{
  status: "ok" | "degraded" | "down";
  model?: string;
  latencyMs?: number;
  error?: string;
}> {
  const baseUrl = endpoint.replace(/\/+$/, "",);
  const state = {
    name: CUSTOM_PROVIDER_NAME,
    baseUrl,
    apiKey,
    defaultModel: "",
    timeout: PROBE_TIMEOUT_MS,
    retries: 0,
    headers: {},
  };

  return await makeHealthCheckDispatch(listModelsDispatch,)(state,);
}

/**
 * Build a temporary provider for a BYOK probe against a server-configured named instance.
 * The apiKey is the caller's own BYOK key; env/credential refs are cleared so the server key
 * is never read. Returns undefined when the provider kind cannot be constructed from config.
 * @param config
 * @param providerName
 * @param apiKey
 * @returns probe provider or undefined
 */
function buildByoProbeProvider(config: Config, providerName: string, apiKey: string,): LLMProvider | undefined {
  const providers = config.generation.providers;
  const oai = providers.openaiCompatible.find((instance,) => instance.name === providerName);
  if (oai) {
    return new OpenAiCompatibleProvider({
      ...oai,
      apiKey,
      apiKeyEnv: undefined,
      subscriptionCredentialEnv: undefined,
      timeout: PROBE_TIMEOUT_MS,
    },);
  }

  if (providers.anthropic?.name === providerName) {
    return new AnthropicProvider({
      ...providers.anthropic,
      apiKey,
      apiKeyEnv: undefined,
      subscriptionCredentialEnv: undefined,
      timeout: PROBE_TIMEOUT_MS,
    },);
  }

  if (providers.ollamaNative?.name === providerName) {
    return new OllamaNativeProvider({
      ...providers.ollamaNative,
      apiKey,
      apiKeyEnv: undefined,
      subscriptionCredentialEnv: undefined,
      timeout: PROBE_TIMEOUT_MS,
    },);
  }

  const deepl = providers.deepl;
  if (deepl?.name === providerName) {
    return new DeepLProvider({
      ...deepl,
      authKey: apiKey,
      timeout: PROBE_TIMEOUT_MS,
    },);
  }

  const libretranslate = providers.libretranslate;
  if (libretranslate?.name === providerName) {
    return new LibreTranslateProvider({
      ...libretranslate,
      apiKey,
      timeout: PROBE_TIMEOUT_MS,
    },);
  }

  const googleTranslate = providers.googleTranslate;
  if (googleTranslate?.name === providerName) {
    return new GoogleTranslateProvider({
      ...googleTranslate,
      apiKey,
      timeout: PROBE_TIMEOUT_MS,
    },);
  }

  return undefined;
}

/**
 * @param error
 * @returns 4xx response for blocked probe targets
 */
function blockedProbeResponse(error: ProbeUrlBlockedError,): Response {
  return jsonError({ message: error.message, status: 400, },);
}

/**
 * @param error
 * @returns actionable 4xx when a stored BYO key cannot be decrypted
 */
function byoDecryptErrorResponse(_error: ByoKeyDecryptError,): Response {
  return jsonError(
    {
      message: "Stored BYO key cannot be decrypted. Re-save the key and try again.",
      status: 400,
    },
  );
}

/**
 * @param database
 * @param config
 * @param userId
 * @returns probe response
 */
async function handleCustomTestConnection(
  database: Kysely<DB>,
  config: Config,
  userId: string,
): Promise<Response> {
  const endpoint = await readUserApiEndpoint(database, userId,);
  if (!endpoint) {
    return jsonError(
      { message: "No Custom API endpoint configured. Save an endpoint in settings first.", status: 400, },
    );
  }

  let validatedUrl: URL;
  try {
    validatedUrl = await assertProbeUrl(endpoint,);
  } catch (error) {
    if (error instanceof ProbeUrlBlockedError) { return blockedProbeResponse(error,); }
    throw error;
  }

  let apiKey: string | undefined;
  try {
    apiKey = await userApiKeyResolver({ userId, config, db: database, },)(CUSTOM_PROVIDER_NAME,);
  } catch (error) {
    if (error instanceof ByoKeyDecryptError) { return byoDecryptErrorResponse(error,); }
    throw error;
  }

  if (!apiKey) {
    return jsonError(
      { message: "No Custom BYO API key configured. Save a Custom key in BYO API keys first.", status: 400, },
    );
  }

  try {
    const result = await probeCustomEndpoint(validatedUrl.toString(), apiKey,);
    return jsonResponse({
      ok: result.status === "ok",
      status: result.status,
      model: result.model,
      latencyMs: result.latencyMs,
      error: result.error,
    },);
  } catch (error) {
    return jsonResponse({
      ok: false,
      status: "error",
      error: asError(error,).message,
    },);
  }
}

/**
 * POST /api/generation/test-connection
 *
 * Test connectivity to a provider. Body:
 *   { provider: string, model?: string }
 *
 * Named providers resolve through the user-key-aware path (BYOK key wins over server key).
 * Custom probes the user's saved endpoint + BYOK key after SSRF validation.
 * @param body
 * @param config
 * @param userId
 * @param db
 * @returns probe response
 */
export async function handleTestConnection(
  body: unknown,
  config?: Config,
  userId?: string,
  db?: Kysely<DB>,
): Promise<Response> {
  const authUserId = requireUserId({ userId, },);
  if (typeof authUserId !== "string") { return authUserId; }

  const input = validateTestConnection(body,);
  if (!input) {
    return jsonError({ message: "provider is required", status: 400, },);
  }

  if (!config || !db) {
    return jsonError({ message: "Provider configuration is unavailable", status: 500, },);
  }

  if (isCustomProviderName(input.provider,)) {
    return await handleCustomTestConnection(db, config, authUserId,);
  }

  let resolved;
  try {
    resolved = await resolveProvider({
      provider: input.provider,
      model: input.model,
      userId: authUserId,
      config,
      db,
    },);
  } catch (error) {
    if (error instanceof ByoKeyDecryptError) { return byoDecryptErrorResponse(error,); }
    if (error instanceof Error && error.message.startsWith("No provider resolved for ",)) {
      return jsonError({ message: `Provider "${input.provider}" not found`, status: 404, },);
    }

    throw error;
  }

  try {
    // BYOK present: probe with the user's key only (never server key, no fallback).
    // BYOK absent: probing the configured server instance is acceptable (existing behavior).
    let result: { status: "ok" | "degraded" | "down"; model?: string; latencyMs?: number; error?: string };
    if (resolved.resolvedApiKey) {
      const probeProvider = buildByoProbeProvider(config, resolved.resolvedProviderName, resolved.resolvedApiKey,);
      if (!probeProvider) {
        return jsonError(
          {
            message: `Provider "${resolved.resolvedProviderName}" cannot be probed with a BYO key`,
            status: 400,
          },
        );
      }

      result = await probeProvider.healthCheck();
    } else {
      result = await resolved.provider.healthCheck();
    }

    return jsonResponse({
      ok: result.status === "ok",
      status: result.status,
      model: result.model,
      latencyMs: result.latencyMs,
      error: result.error,
    },);
  } catch (error) {
    return jsonResponse({
      ok: false,
      status: "error",
      error: asError(error,).message,
    },);
  }
}
