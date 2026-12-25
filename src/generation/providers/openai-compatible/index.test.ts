// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import type { ProviderInstanceConfig, } from "../../../config/schema";
import { OpenAiCompatibleProvider, } from "./index";

/**
 * @param overrides config overrides
 */
function config(overrides?: Partial<ProviderInstanceConfig>,): ProviderInstanceConfig {
  return {
    name: "compat-test",
    label: "Compat Test",
    baseUrl: "http://localhost:8080/v1",
    model: "test-model",
    timeout: 1000,
    retries: 1,
    allowUserApiKey: true,
    models: {},
    ...overrides,
  };
}

describe("OpenAiCompatibleProvider construction", () => {
  test("builds with capabilities for the OpenAI-compatible family", () => {
    const provider = new OpenAiCompatibleProvider(config(),);
    expect(provider.capabilities.type,).toBe("openai-compatible",);
    expect(provider.capabilities.label,).toBe("OpenAI Compatible",);
    expect(provider.capabilities.tools,).toBe(true,);
    expect(provider.capabilities.thinking,).toBe(true,);
  });

  test("rejects a missing base URL without a default", () => {
    expect(() => new OpenAiCompatibleProvider(config({ baseUrl: "", },),)).toThrow();
  });

  const ENV_KEY = "LL_TEST_LEMONADE_API_KEY";
  const originalFetch = globalThis.fetch;
  const savedEnv = process.env[ENV_KEY];

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (savedEnv === undefined) { delete process.env[ENV_KEY]; }
    else { process.env[ENV_KEY] = savedEnv; }
  },);

  test("apiKeyEnv resolves the env value into the Authorization header", async () => {
    process.env[ENV_KEY] = "fake-test-key";
    let seenAuthorization: string | null | undefined;
    globalThis.fetch = (async (input: unknown, init?: RequestInit,) => {
      const headers = input instanceof Request ? input.headers : init?.headers;
      seenAuthorization = headers instanceof Headers
        ? headers.get("Authorization",)
        : (headers as Record<string, string> | undefined)?.Authorization;

      return new Response(JSON.stringify({ data: [{ id: "m1", },], },), {
        status: 200,
        headers: { "Content-Type": "application/json", },
      },);
    }) as unknown as typeof fetch;

    const provider = new OpenAiCompatibleProvider(config({ apiKeyEnv: ENV_KEY, apiKey: "inline-ignored", },),);
    await provider.listModels();
    expect(seenAuthorization,).toBe("Bearer fake-test-key",);
  });

  test("subscriptionCredentialEnv resolves the env value into the Authorization header, value never in config", async () => {
    process.env[ENV_KEY] = "fake-subscription-credential";
    let seenAuthorization: string | null | undefined;
    globalThis.fetch = (async (input: unknown, init?: RequestInit,) => {
      const headers = input instanceof Request ? input.headers : init?.headers;
      seenAuthorization = headers instanceof Headers
        ? headers.get("Authorization",)
        : (headers as Record<string, string> | undefined)?.Authorization;

      return new Response(JSON.stringify({ data: [{ id: "m1", },], },), {
        status: 200,
        headers: { "Content-Type": "application/json", },
      },);
    }) as unknown as typeof fetch;

    const cfg = config({ authMode: "subscription", subscriptionCredentialEnv: ENV_KEY, apiKey: "inline-ignored", },);
    const provider = new OpenAiCompatibleProvider(cfg,);
    await provider.listModels();
    expect(seenAuthorization,).toBe("Bearer fake-subscription-credential",);
    expect(JSON.stringify(cfg,),).not.toContain("fake-subscription-credential",);
  });

  test("subscriptionCredentialEnv fails closed when unset or malformed", () => {
    delete process.env[ENV_KEY];
    expect(() =>
      new OpenAiCompatibleProvider(config({ authMode: "subscription", subscriptionCredentialEnv: ENV_KEY, },),)
    ).toThrow(ENV_KEY,);

    expect(() => new OpenAiCompatibleProvider(config({ subscriptionCredentialEnv: "not a name", },),)).toThrow(
      "subscriptionCredentialEnv",
    );
  });

  test("apiKeyEnv fails closed when the env var is unset or malformed", () => {
    delete process.env[ENV_KEY];
    expect(() => new OpenAiCompatibleProvider(config({ apiKeyEnv: ENV_KEY, },),)).toThrow(ENV_KEY,);
    expect(() => new OpenAiCompatibleProvider(config({ apiKeyEnv: "not a name", },),)).toThrow("apiKeyEnv",);
  });

  test("rejects an invalid base URL", () => {
    expect(() => new OpenAiCompatibleProvider(config({ baseUrl: "::::", },),)).toThrow();
  });
});
