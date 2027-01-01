// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Endpoint resolution: file config first, stored provider second. */
import { afterAll, beforeAll, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { deleteConfig, setConfig, } from "../../admin/config";
import type { Config, ProviderInstanceConfig, } from "../../config/schema";
import { createConfigSchema, } from "../../config/schema-class";
import { initSmk, } from "../../crypto/smk";
import type { DB, } from "../../db/schema";
import {
  serverProviderDescriptorKey,
  serverProviderSecretKey,
} from "../../generation/providers/server-provider-store";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { HONKBOX_PROVIDER_NAME, resolveHonkboxEndpoint, } from "./endpoint";

const FILE_BASE = "https://honkbox.example.com/v1";
const STORED_BASE = "https://stored-honkbox.example.com/v1";
const ENV_BASE = "https://env-honkbox.example.com/v1";
const ORIGINAL_ENV = {
  baseUrl: process.env.HONKBOX_BASE_URL,
  apiKey: process.env.HONKBOX_API_KEY,
};

let fixture: TestDb;
let db: Kysely<DB>;

/**
 * @param entries - file-config provider instances
 * @returns a config carrying exactly those instances
 */
function fileConfig(entries: Config["generation"]["providers"]["openaiCompatible"],): Config {
  const config = structuredClone(createConfigSchema().defaults,) as Config;
  config.generation.providers.openaiCompatible = entries;

  return config;
}

/** Base file-config entry; callers override name, URL and key per case. */
function makeInstance(overrides?: Partial<ProviderInstanceConfig>,): ProviderInstanceConfig {
  return {
    name: HONKBOX_PROVIDER_NAME,
    label: HONKBOX_PROVIDER_NAME,
    baseUrl: FILE_BASE,
    model: "demo-model",
    timeout: 30_000,
    retries: 3,
    allowUserApiKey: true,
    models: {},
    ...overrides,
  };
}

/**
 * Seed a stored honkbox descriptor together with its sealed key.
 */
async function seedStored(): Promise<void> {
  await setConfig(
    db,
    serverProviderDescriptorKey(HONKBOX_PROVIDER_NAME,),
    JSON.stringify({
      name: HONKBOX_PROVIDER_NAME,
      label: HONKBOX_PROVIDER_NAME,
      baseUrl: STORED_BASE,
      model: "demo-model",
      allowedHosts: ["stored-honkbox.example.com",],
      timeout: 30_000,
      retries: 3,
      allowUserApiKey: true,
      setDefault: false,
    },),
  );

  await setConfig(db, serverProviderSecretKey(HONKBOX_PROVIDER_NAME,), "sk-seeded-value",);
}

/** @returns a config with the given honkbox auto-start settings */
function autoStartConfig(autoStart: { enabled: boolean; port?: number; apiKey?: string },): Config {
  const config = fileConfig([],);
  config.generation.autoStart = { honkbox: autoStart, };
  return config;
}

/** Clear endpoint env vars so precedence tests are deterministic. */
function clearEnv(): void {
  delete process.env.HONKBOX_BASE_URL;
  delete process.env.HONKBOX_API_KEY;
}

beforeAll(async () => {
  clearEnv();
  fixture = await createTestDb();
  db = fixture.db;
  await initSmk({
    serverEncryptionKey: "f".repeat(64,),
    required: false,
    compressThreshold: 1024,
    compressAlgorithm: "gzip",
  },);
},);

afterAll(async () => {
  clearEnv();
  if (ORIGINAL_ENV.baseUrl !== undefined) { process.env.HONKBOX_BASE_URL = ORIGINAL_ENV.baseUrl; }
  if (ORIGINAL_ENV.apiKey !== undefined) { process.env.HONKBOX_API_KEY = ORIGINAL_ENV.apiKey; }
  await initSmk({ required: false, compressThreshold: 1024, compressAlgorithm: "gzip", },);
  await fixture.sqlite.close();
},);

test("file config wins and carries its api key", async () => {
  const endpoint = await resolveHonkboxEndpoint({
    config: fileConfig([makeInstance({ apiKey: "sk-file", },),],),
    database: db,
  },);

  expect(endpoint,).toEqual({ baseUrl: FILE_BASE, apiKey: "sk-file", },);
});

test("file config without a key omits the api key property", async () => {
  const endpoint = await resolveHonkboxEndpoint({
    config: fileConfig([makeInstance(),],),
    database: db,
  },);

  expect(endpoint?.baseUrl,).toBe(FILE_BASE,);
  expect("apiKey" in (endpoint ?? {}),).toBe(false,);
});

test("stored provider fills in when file config names another instance", async () => {
  await seedStored();
  const endpoint = await resolveHonkboxEndpoint({
    config: fileConfig([makeInstance({ name: "other", baseUrl: "https://other.example.com/v1", },),],),
    database: db,
  },);

  expect(endpoint,).toEqual({ baseUrl: STORED_BASE, apiKey: "sk-seeded-value", },);
  await deleteConfig(db, serverProviderDescriptorKey(HONKBOX_PROVIDER_NAME,),);
  await deleteConfig(db, serverProviderSecretKey(HONKBOX_PROVIDER_NAME,),);
});

test("stored provider without a sealed key omits the api key property", async () => {
  await seedStored();
  await deleteConfig(db, serverProviderSecretKey(HONKBOX_PROVIDER_NAME,),);
  const endpoint = await resolveHonkboxEndpoint({
    config: fileConfig([],),
    database: db,
  },);

  expect(endpoint?.baseUrl,).toBe(STORED_BASE,);
  expect("apiKey" in (endpoint ?? {}),).toBe(false,);
  await deleteConfig(db, serverProviderDescriptorKey(HONKBOX_PROVIDER_NAME,),);
});

test("no file or stored endpoint resolves to undefined", async () => {
  const endpoint = await resolveHonkboxEndpoint({
    config: fileConfig([],),
    database: db,
  },);

  expect(endpoint,).toBeUndefined();
});

test("enabled autoStart resolves default loopback endpoint and api key", async () => {
  clearEnv();
  const endpoint = await resolveHonkboxEndpoint({
    config: autoStartConfig({ enabled: true, apiKey: "sk-auto", },),
    database: db,
  },);

  expect(endpoint,).toEqual({ baseUrl: "http://127.0.0.1:9010/v1", apiKey: "sk-auto", },);
});

test("enabled autoStart uses configured port and omits missing key", async () => {
  clearEnv();
  const endpoint = await resolveHonkboxEndpoint({
    config: autoStartConfig({ enabled: true, port: 9011, },),
    database: db,
  },);

  expect(endpoint,).toEqual({ baseUrl: "http://127.0.0.1:9011/v1", },);
  expect("apiKey" in (endpoint ?? {}),).toBe(false,);
});

test("disabled autoStart resolves to undefined", async () => {
  clearEnv();
  const endpoint = await resolveHonkboxEndpoint({
    config: autoStartConfig({ enabled: false, port: 9011, apiKey: "sk-auto", },),
    database: db,
  },);

  expect(endpoint,).toBeUndefined();
});

test("env fallback beats autoStart and carries its key", async () => {
  clearEnv();
  process.env.HONKBOX_BASE_URL = ENV_BASE;
  process.env.HONKBOX_API_KEY = "sk-env";
  try {
    const endpoint = await resolveHonkboxEndpoint({
      config: autoStartConfig({ enabled: true, port: 9011, apiKey: "sk-auto", },),
      database: db,
    },);

    expect(endpoint,).toEqual({ baseUrl: ENV_BASE, apiKey: "sk-env", },);
  } finally {
    clearEnv();
  }
});

test("stored provider beats env and autoStart", async () => {
  clearEnv();
  await seedStored();
  process.env.HONKBOX_BASE_URL = ENV_BASE;
  process.env.HONKBOX_API_KEY = "sk-env";
  try {
    const endpoint = await resolveHonkboxEndpoint({
      config: autoStartConfig({ enabled: true, port: 9011, apiKey: "sk-auto", },),
      database: db,
    },);

    expect(endpoint,).toEqual({ baseUrl: STORED_BASE, apiKey: "sk-seeded-value", },);
  } finally {
    clearEnv();
    await deleteConfig(db, serverProviderDescriptorKey(HONKBOX_PROVIDER_NAME,),);
    await deleteConfig(db, serverProviderSecretKey(HONKBOX_PROVIDER_NAME,),);
  }
});

test("file config beats stored, env and autoStart", async () => {
  clearEnv();
  await seedStored();
  process.env.HONKBOX_BASE_URL = ENV_BASE;
  process.env.HONKBOX_API_KEY = "sk-env";
  try {
    const endpoint = await resolveHonkboxEndpoint({
      config: (() => {
        const config = autoStartConfig({ enabled: true, port: 9011, apiKey: "sk-auto", },);
        config.generation.providers.openaiCompatible = [makeInstance({ apiKey: "sk-file", },),];
        return config;
      })(),
      database: db,
    },);

    expect(endpoint,).toEqual({ baseUrl: FILE_BASE, apiKey: "sk-file", },);
  } finally {
    clearEnv();
    await deleteConfig(db, serverProviderDescriptorKey(HONKBOX_PROVIDER_NAME,),);
    await deleteConfig(db, serverProviderSecretKey(HONKBOX_PROVIDER_NAME,),);
  }
});
