// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Regression tests: the BYO API key store accepts every provider the
 * registry can dispatch to — not only the openai-compatible ones.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../config/schema";
import type { DB, } from "../db/schema";
import {
  findProviderInstance,
  findSdProviderInstance,
  listProviderInstances,
} from "../generation/providers/provider-instances";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertUsers, } from "../test-utils/insert-helpers";
import { uid, } from "../utils";
import { apiKeysRoutes, } from "./api-keys";

/**
 * @param enabled - whether the BYO API key feature is enabled
 * @returns a config with an openai-compatible, an anthropic and an ollama instance
 */
function testConfig(enabled = true,): Config {
  return {
    byoKey: { enabled, encryptionKey: "test-encryption-key-32-bytes!!", },
    generation: {
      providers: {
        openaiCompatible: [{ name: "test-prov", },],
        anthropic: { name: "anthropic", },
        ollamaNative: { name: "ollama-native", },
        sd: [{ name: "sd-remote", allowUserApiKey: true, },],
        video: [{ name: "video-remote", },],
      },
    },
  } as unknown as Config;
}

/**
 * @param db
 * @param userId
 * @param cfg
 * @returns the mounted api-keys app
 */
function makeApp(db: Kysely<DB>, userId: string | null, cfg: Config,): Elysia {
  return new Elysia({ name: "test-api-keys-providers", },)
    .derive({ as: "scoped", }, () => ({ userId, userRole: "user", }),)
    .use(apiKeysRoutes({ database: db, config: cfg, },),) as unknown as Elysia;
}

/**
 * @param app
 * @param providerName
 * @returns the store response
 */
function storeKey(app: Elysia, providerName: string,): Promise<Response> {
  return app.handle(
    new Request("http://localhost/api/user-api-keys", {
      method: "POST",
      headers: { "Content-Type": "application/json", },
      body: JSON.stringify({ name: providerName, provider: providerName, api_key: "sk-fixture-key-0123456789", },),
    },),
  );
}

describe("BYO key store provider validation", () => {
  let db: Kysely<DB>;
  const userId = uid();

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    await insertUsers(db, `user-${userId}`, "Key User", { id: userId, } as never,);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("a native anthropic provider name is accepted", async () => {
    const app = makeApp(db, userId, testConfig(),);

    const res = await storeKey(app, "anthropic",);

    expect(res.status,).toBe(200,);
    const stored: { ok: boolean; provider: string } = await res.json();
    expect(stored.ok,).toBe(true,);
    expect(stored.provider,).toBe("anthropic",);

    const rows = await db
      .selectFrom("user_api_keys",)
      .select("id",)
      .where("user_id", "=", userId,)
      .where("provider_name", "=", "anthropic",)
      .execute();

    expect(rows,).toHaveLength(1,);
  });

  test("a native ollama provider name is accepted", async () => {
    const app = makeApp(db, userId, testConfig(),);

    const res = await storeKey(app, "ollama-native",);

    expect(res.status,).toBe(200,);
    const stored: { ok: boolean; provider: string } = await res.json();
    expect(stored.provider,).toBe("ollama-native",);
  });

  test("an unknown provider is still rejected", async () => {
    const app = makeApp(db, userId, testConfig(),);

    const res = await storeKey(app, "ghost-prov",);

    expect(res.status,).toBe(400,);
  });

  test("a config without openai-compatible providers still resolves the native ones", async () => {
    const cfg = {
      byoKey: { enabled: true, encryptionKey: "test-encryption-key-32-bytes!!", },
      generation: {
        providers: {
          anthropic: { name: "anthropic", },
        },
      },
    } as unknown as Config;

    const app = makeApp(db, userId, cfg,);
    const res = await storeKey(app, "anthropic",);

    expect(res.status,).toBe(200,);
  });

  test("the shared instance list covers every registry-backed provider", () => {
    const names = listProviderInstances(testConfig(),).map((instance,) => instance.name);

    expect(names,).toContain("test-prov",);
    expect(names,).toContain("anthropic",);
    expect(names,).toContain("ollama-native",);
    expect(findProviderInstance(testConfig(), "anthropic",)?.allowUserApiKey,).toBe(true,);
    expect(findProviderInstance(testConfig(), "ghost-prov",),).toBeUndefined();
  });

  test("a provider that forbids user keys is reported as such", () => {
    const cfg = {
      byoKey: { enabled: true, encryptionKey: "test-encryption-key-32-bytes!!", },
      generation: {
        providers: {
          openaiCompatible: [{ name: "test-prov", },],
          anthropic: { name: "anthropic", allowUserApiKey: false, },
        },
      },
    } as unknown as Config;

    expect(findProviderInstance(cfg, "anthropic",)?.allowUserApiKey,).toBe(false,);
  });

  // ── Image providers (generation.providers.sd) — BYOK image coverage ──

  test("a configured image provider name is accepted", async () => {
    const app = makeApp(db, userId, testConfig(),);

    const res = await storeKey(app, "sd-remote",);

    expect(res.status,).toBe(200,);
    const stored: { ok: boolean; provider: string } = await res.json();
    expect(stored.provider,).toBe("sd-remote",);

    const rows = await db
      .selectFrom("user_api_keys",)
      .select("api_key_encrypted",)
      .where("user_id", "=", userId,)
      .where("provider_name", "=", "sd-remote",)
      .executeTakeFirst();

    // Stored encrypted — the plaintext key is never persisted.
    expect(rows?.api_key_encrypted,).toBeDefined();
    expect(rows?.api_key_encrypted,).not.toContain("sk-fixture",);
  });

  test("an unknown image provider name is still rejected", async () => {
    const app = makeApp(db, userId, testConfig(),);

    const res = await storeKey(app, "sd-ghost",);

    expect(res.status,).toBe(400,);
  });

  test("the sd instance list covers image providers with the opt-out flag", () => {
    const cfg = {
      generation: {
        providers: {
          sd: [
            { name: "sd-remote", allowUserApiKey: true, },
            { name: "sd-pinned", allowUserApiKey: false, },
            { name: "sd-default", },
          ],
        },
      },
    } as unknown as Config;

    expect(findSdProviderInstance(cfg, "sd-pinned",)?.allowUserApiKey,).toBe(false,);
    // Absent flag defaults to allowed — the historical default-allow rule.
    expect(findSdProviderInstance(cfg, "sd-default",)?.allowUserApiKey,).toBe(true,);
    expect(findSdProviderInstance(cfg, "sd-ghost",),).toBeUndefined();
  });
});

describe("BYOK provider name list", () => {
  let db: Kysely<DB>;
  const userId = uid();

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    await insertUsers(db, `user-${userId}`, "Key User", { id: userId, } as never,);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("a signed-in non-admin user gets the sorted union of every eligible instance", async () => {
    const app = makeApp(db, userId, testConfig(),);

    const res = await app.handle(
      new Request("http://localhost/api/user-api-keys/providers",),
    );

    expect(res.status,).toBe(200,);
    const body: { providers: string[] } = await res.json();

    // reserved Custom key + chat + image + video instances, sorted and de-duplicated.
    expect(body.providers,).toEqual([
      "Custom",
      "anthropic",
      "ollama-native",
      "sd-remote",
      "test-prov",
      "video-remote",
    ],);
  });

  test("a signed-in user gets 403 when the BYO feature is disabled", async () => {
    const app = makeApp(db, userId, testConfig(false,),);

    const res = await app.handle(
      new Request("http://localhost/api/user-api-keys/providers",),
    );

    expect(res.status,).toBe(403,);
    const body: { error?: string } = await res.json();
    expect(body.error,).toBe("BYO API key feature is disabled",);
  });

  test("an anonymous caller is rejected with 401", async () => {
    const app = makeApp(db, null, testConfig(),);

    const res = await app.handle(
      new Request("http://localhost/api/user-api-keys/providers",),
    );

    expect(res.status,).toBe(401,);
  });

  test("the listing carries provider names only — no key material", async () => {
    const app = makeApp(db, userId, testConfig(),);

    const res = await app.handle(
      new Request("http://localhost/api/user-api-keys/providers",),
    );

    expect(res.status,).toBe(200,);
    const body: { providers: string[] } = await res.json();

    expect(Object.keys(body,).sort(),).toEqual(["meta", "providers",],);
    expect(body.providers.every((name,) => typeof name === "string"),).toBe(true,);
    expect(JSON.stringify(body,),).not.toMatch(/api[_-]?key|secret/i,);
  });
});
