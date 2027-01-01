// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for generation/generation-routes/test-connection.ts — the
 * POST /api/generation/test-connection handler.
 *
 * Covers auth, validation, unknown provider, healthy/degraded/failing health
 * checks, BYOK decrypt failure, and Custom endpoint/key guardrails.
 */
import { afterAll, describe, expect, it, } from "bun:test";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import { encryptValue, } from "../../crypto";
import type { DB, } from "../../db/schema";
import { registerProvider, unregisterProvider, } from "../providers/registry";
import type { LLMProvider, } from "../providers/types";
import { ByoKeyDecryptError, } from "../providers/user-api-key";
import { handleTestConnection, } from "./test-connection";

function fakeDb(opts?: { endpoint?: string; customKeyEncrypted?: string },): Kysely<DB> {
  const chain = {
    selectAll: () => chain,
    select: () => chain,
    where: () => chain,
    executeTakeFirst: async () => {
      return opts?.endpoint !== undefined
        ? { settings: JSON.stringify({ apiEndpoint: opts.endpoint, },), }
        : undefined;
    },
  };

  return {
    selectFrom: (table: string,) => {
      if (table === "users") {
        return {
          select: () => ({
            where: () => ({
              executeTakeFirst: async () =>
                opts?.endpoint !== undefined
                  ? { settings: JSON.stringify({ apiEndpoint: opts.endpoint, },), }
                  : undefined,
            }),
          }),
        };
      }

      return chain;
    },
  } as unknown as Kysely<DB>;
}

function testConfig(): Config {
  return {
    generation: {
      defaultProvider: "test-conn-healthy",
      defaultModels: {},
      providers: {
        openaiCompatible: [
          {
            name: "test-conn-healthy",
            label: "t",
            baseUrl: "http://localhost:9999/v1",
            model: "m",
            timeout: 5000,
            retries: 0,
            allowUserApiKey: true,
            models: {},
          },
          {
            name: "test-conn-degraded",
            label: "t",
            baseUrl: "http://localhost:9999/v1",
            model: "m",
            timeout: 5000,
            retries: 0,
            allowUserApiKey: true,
            models: {},
          },
          {
            name: "test-conn-throwing",
            label: "t",
            baseUrl: "http://localhost:9999/v1",
            model: "m",
            timeout: 5000,
            retries: 0,
            allowUserApiKey: true,
            models: {},
          },
          {
            name: "byok-named",
            label: "t",
            baseUrl: "http://localhost:9999/v1",
            model: "m",
            timeout: 5000,
            retries: 0,
            allowUserApiKey: true,
            models: {},
          },
        ],
      },
    },
    byoKey: { enabled: false, },
  } as unknown as Config;
}

function registerFake(name: string, healthCheck: LLMProvider["healthCheck"],): void {
  registerProvider(name, {
    capabilities: { streaming: false, tools: false, vision: false, thinking: false, },
    healthCheck,
  } as unknown as LLMProvider,);
}

const BYOK_SECRET = "tc-encryption-key";

/** DB stub: stored BYO key row for the resolver, optional users.settings row. */
function byokDb(encrypted: string, settings?: string,): Kysely<DB> {
  return {
    selectFrom: (table: string,) => {
      if (table === "user_api_keys") {
        return {
          selectAll: () => ({
            where: () => ({
              where: () => ({
                executeTakeFirst: async () => ({ api_key_encrypted: encrypted, key_version: 1, }),
              }),
            }),
          }),
        };
      }

      return {
        select: () => ({
          where: () => ({
            executeTakeFirst: async () => (settings === undefined ? undefined : { settings, }),
          }),
        }),
      };
    },
  } as unknown as Kysely<DB>;
}

/** Config with BYO enabled and one named instance per probeable provider kind. */
function byokConfig(): Config {
  const config = testConfig();
  config.byoKey = { enabled: true, encryptionKey: BYOK_SECRET, } as Config["byoKey"];
  const providers = config.generation.providers as unknown as Record<string, unknown>;
  providers.anthropic = {
    name: "byok-anthropic",
    label: "A",
    baseUrl: "http://127.0.0.1:1",
    model: "claude-test",
    timeout: 1000,
    retries: 0,
    allowUserApiKey: true,
  };

  providers.ollamaNative = {
    name: "byok-ollama",
    label: "O",
    baseUrl: "http://127.0.0.1:1",
    model: "llama-test",
    timeout: 1000,
    retries: 0,
    allowUserApiKey: true,
  };

  providers.deepl = {
    name: "byok-deepl",
    label: "D",
    authKey: "server",
    freeTier: false,
    model: "en-us",
    timeout: 1000,
    retries: 0,
    allowUserApiKey: true,
  };

  providers.libretranslate = {
    name: "byok-libre",
    label: "L",
    baseUrl: "http://127.0.0.1:1",
    timeout: 1000,
    retries: 0,
    allowUserApiKey: true,
  };

  providers.googleTranslate = { name: "byok-google", label: "G", timeout: 1000, retries: 0, allowUserApiKey: true, };
  return config;
}

function registerByokFake(name: string,): void {
  registerFake(name, async () => ({ status: "ok" as const, model: "server", latencyMs: 1, }),);
}

afterAll(() => {
  unregisterProvider("test-conn-healthy",);
  unregisterProvider("test-conn-degraded",);
  unregisterProvider("test-conn-throwing",);
  unregisterProvider("byok-named",);
  unregisterProvider("byok-anthropic",);
  unregisterProvider("byok-ollama",);
  unregisterProvider("byok-deepl",);
  unregisterProvider("byok-libre",);
  unregisterProvider("byok-google",);
  unregisterProvider("byok-unprobeable",);
},);

describe("handleTestConnection", () => {
  it("returns 401 when the request is unauthenticated", async () => {
    const response = await handleTestConnection({ provider: "anything", },);
    expect(response,).toBeInstanceOf(Response,);
    expect(response.status,).toBe(401,);
  });

  it.each([
    ["missing body", null,],
    ["non-object body", "provider=foo",],
    ["missing provider field", { model: "m", },],
    ["non-string provider field", { provider: 42, },],
    ["empty provider field", { provider: "", },],
  ],)("returns 400 for %s", async (_label, body,) => {
    const response = await handleTestConnection(body, testConfig(), "user-1", fakeDb(),);
    expect(response.status,).toBe(400,);
    const data = (await response.json()) as Record<string, unknown>;
    expect(data.error,).toBe("provider is required",);
  },);

  it("returns 404 for an unregistered provider", async () => {
    const response = await handleTestConnection(
      { provider: "no-such-provider", },
      testConfig(),
      "user-1",
      fakeDb(),
    );

    expect(response.status,).toBe(404,);
    const data = (await response.json()) as Record<string, unknown>;
    expect(data.error,).toBe('Provider "no-such-provider" not found',);
  });

  it("reports ok for a healthy provider", async () => {
    registerFake("test-conn-healthy", async () => ({
      status: "ok" as const,
      model: "fake-model",
      latencyMs: 3,
    }),);

    const response = await handleTestConnection(
      { provider: "test-conn-healthy", model: "ignored", },
      testConfig(),
      "user-1",
      fakeDb(),
    );

    expect(response.status,).toBe(200,);
    const data = (await response.json()) as Record<string, unknown>;
    expect(data.ok,).toBe(true,);
    expect(data.status,).toBe("ok",);
    expect(data.model,).toBe("fake-model",);
    expect(data.latencyMs,).toBe(3,);
    expect(data.error,).toBeUndefined();
  });

  it("reports not-ok for a degraded provider", async () => {
    registerFake("test-conn-degraded", async () => ({ status: "degraded" as const, latencyMs: 1, }),);

    const response = await handleTestConnection(
      { provider: "test-conn-degraded", },
      testConfig(),
      "user-1",
      fakeDb(),
    );

    const data = (await response.json()) as Record<string, unknown>;
    expect(data.ok,).toBe(false,);
    expect(data.status,).toBe("degraded",);
  });

  it("reports an error payload when healthCheck throws", async () => {
    registerFake("test-conn-throwing", async () => {
      throw new Error("connection refused",);
    },);

    const response = await handleTestConnection(
      { provider: "test-conn-throwing", },
      testConfig(),
      "user-1",
      fakeDb(),
    );

    expect(response.status,).toBe(200,);
    const data = (await response.json()) as Record<string, unknown>;
    expect(data.ok,).toBe(false,);
    expect(data.status,).toBe("error",);
    expect(data.error,).toBe("connection refused",);
  });

  it("surfaces BYOK decrypt failures as actionable 400 without probing server key", async () => {
    const calls: string[] = [];
    registerFake("byok-named", async () => {
      calls.push("server-health-check",);
      return { status: "ok" as const, model: "server", latencyMs: 1, };
    },);

    const config = testConfig();
    config.byoKey = {
      enabled: true,
      encryptionKey: "a".repeat(64,),
    } as Config["byoKey"];

    const db = {
      selectFrom: (table: string,) => {
        if (table !== "user_api_keys") {
          return {
            select: () => ({ where: () => ({ executeTakeFirst: async () => undefined, }), }),
            selectAll: () => ({ where: () => ({ where: () => ({ executeTakeFirst: async () => undefined, }), }), }),
          };
        }

        return {
          selectAll: () => ({
            where: () => ({
              where: () => ({
                executeTakeFirst: async () => {
                  throw new ByoKeyDecryptError("byok-named", "user-1",);
                },
              }),
            }),
          }),
        };
      },
    } as unknown as Kysely<DB>;

    const response = await handleTestConnection({ provider: "byok-named", }, config, "user-1", db,);

    expect(response.status,).toBe(400,);
    const data = (await response.json()) as Record<string, unknown>;
    expect(String(data.error,),).toContain("cannot be decrypted",);
    expect(String(data.error,),).not.toContain("a".repeat(64,),);
    expect(calls,).toEqual([],);
  });

  it("rejects Custom probe when endpoint is missing", async () => {
    const response = await handleTestConnection(
      { provider: "Custom", },
      testConfig(),
      "user-1",
      fakeDb(),
    );

    expect(response.status,).toBe(400,);
    const data = (await response.json()) as Record<string, unknown>;
    expect(String(data.error,),).toContain("No Custom API endpoint configured",);
  });

  it("rejects Custom probe when BYOK key is missing", async () => {
    const response = await handleTestConnection(
      { provider: "Custom", },
      testConfig(),
      "user-1",
      fakeDb({ endpoint: "https://93.184.216.34/v1", },),
    );

    expect(response.status,).toBe(400,);
    const data = (await response.json()) as Record<string, unknown>;
    expect(String(data.error,),).toContain("No Custom BYO API key configured",);
  });

  it("rejects Custom probe for blocked private endpoints", async () => {
    const config = testConfig();
    config.byoKey = { enabled: true, encryptionKey: "b".repeat(64,), } as Config["byoKey"];

    const response = await handleTestConnection(
      { provider: "Custom", },
      config,
      "user-1",
      fakeDb({ endpoint: "http://127.0.0.1:8080/v1", },),
    );

    expect(response.status,).toBe(400,);
    const data = (await response.json()) as Record<string, unknown>;
    expect(String(data.error,),).toContain("Probe target is not allowed",);
  });

  it("returns 500 when provider configuration is unavailable", async () => {
    const response = await handleTestConnection({ provider: "byok-named", }, undefined, "user-1", byokDb("unused",),);
    expect(response.status,).toBe(500,);
    const data = (await response.json()) as Record<string, unknown>;
    expect(String(data.error,),).toContain("Provider configuration is unavailable",);
  });

  it("probes an OpenAI-compatible instance with the BYO key", async () => {
    registerByokFake("byok-named",);
    const db = byokDb(await encryptValue("sk-user-key", BYOK_SECRET,),);
    const response = await handleTestConnection({ provider: "byok-named", }, byokConfig(), "user-1", db,);
    expect(response.status,).toBe(200,);
    const data = (await response.json()) as Record<string, unknown>;
    // The stub baseUrl refuses connections, so the probe reports not-ok.
    expect(data.ok,).toBe(false,);
  }, 20000,);

  for (const provider of ["byok-anthropic", "byok-ollama", "byok-deepl", "byok-libre", "byok-google",]) {
    it(`probes ${provider} with the BYO key`, async () => {
      registerByokFake(provider,);
      const db = byokDb(await encryptValue("sk-user-key", BYOK_SECRET,),);
      const response = await handleTestConnection({ provider, }, byokConfig(), "user-1", db,);
      expect(response.status,).toBe(200,);
      const data = (await response.json()) as Record<string, unknown>;
      expect(data.ok,).toBe(false,);
    }, 20000,);
  }

  it("rejects BYO probing for a provider with no probeable instance", async () => {
    registerByokFake("byok-unprobeable",);
    const db = byokDb(await encryptValue("sk-user-key", BYOK_SECRET,),);
    const response = await handleTestConnection({ provider: "byok-unprobeable", }, byokConfig(), "user-1", db,);
    expect(response.status,).toBe(400,);
    const data = (await response.json()) as Record<string, unknown>;
    expect(String(data.error,),).toContain("cannot be probed with a BYO key",);
  });

  it("probes the Custom endpoint with the saved BYO key", async () => {
    const db = byokDb(
      await encryptValue("sk-custom", BYOK_SECRET,),
      JSON.stringify({ apiEndpoint: "https://93.184.216.34/v1", },),
    );

    const response = await handleTestConnection({ provider: "Custom", }, byokConfig(), "user-1", db,);
    expect(response.status,).toBe(200,);
    const data = (await response.json()) as Record<string, unknown>;
    expect(data.ok,).toBe(false,);
  }, 20000,);

  it("rejects Custom probe when the saved endpoint is blank or not a string", async () => {
    for (const settings of [{ apiEndpoint: 42, }, { apiEndpoint: "   ", },]) {
      const db = byokDb("unused", JSON.stringify(settings,),);
      const response = await handleTestConnection({ provider: "Custom", }, byokConfig(), "user-1", db,);
      expect(response.status,).toBe(400,);
      const data = (await response.json()) as Record<string, unknown>;
      expect(String(data.error,),).toContain("No Custom API endpoint configured",);
    }
  });
});
