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

afterAll(() => {
  unregisterProvider("test-conn-healthy",);
  unregisterProvider("test-conn-degraded",);
  unregisterProvider("test-conn-throwing",);
  unregisterProvider("byok-named",);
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
});
