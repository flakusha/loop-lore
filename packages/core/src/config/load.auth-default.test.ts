// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/load.auth-default.test.ts — environment-aware auth.required default.

import { afterEach, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, } from "node:fs";
import { join, } from "node:path";
import { createLogger, } from "../logger";
import { loadConfig, } from "./load";
import { INSTANCE_ENV_FILE, parseInstanceEnvContent, } from "./load/instance-env";
import { validatePiiSafety, } from "./load/pii-safety";
import { defaultAuthRequired, } from "./run-mode";
import { resetEffectiveServerBindForTests, resolveInstanceDir, } from "./state-dir";

beforeAll(() => {
  createLogger({ level: "error", },);
},);

test("production no-config loadConfig seeds all required secrets and passes validatePiiSafety", () => {
  process.env.NODE_ENV = "production";
  const config = loadConfig(cwdDir,);
  expect(config.auth.required,).toBe(true,);
  expect(() => validatePiiSafety(config,)).not.toThrow();
  const instanceDir = resolveInstanceDir(process.env, config.server,);
  const envPath = join(instanceDir, INSTANCE_ENV_FILE,);
  expect(statSync(envPath,).mode & 0o777,).toBe(0o600,);
  expect(statSync(instanceDir,).mode & 0o777,).toBe(0o700,);
  const entries = new Map(
    parseInstanceEnvContent(readFileSync(envPath, "utf8",),).map((x,) => [x.key, x.value,]),
  );

  for (
    const key of [
      "AUTH_JWT_SECRET",
      "AUTH_CSRF_SECRET",
      "AUTH_ADMIN_USERNAME",
      "AUTH_ADMIN_PASSWORD",
      "SERVER_ENCRYPTION_KEY",
      "NSFW_PII_SECRET",
      "NSFW_FLAG_REPORTER_HASH_SECRET",
      "TELEMETRY_PII_SECRET",
      "BYO_KEY_ENCRYPTION_KEY",
    ]
  ) {
    if (key === "AUTH_ADMIN_USERNAME") {
      expect(entries.get(key,),).toBe("admin",);
    } else {
      expect(entries.get(key,)?.length ?? 0,).toBeGreaterThanOrEqual(32,);
    }
  }

  expect(entries.get("SERVER_ENCRYPTION_KEY",),).toMatch(/^[0-9a-f]{64}$/,);

  // A second loadConfig during the same boot (eager route imports) must reuse
  // the seeded env values rather than fail validatePiiSafety.
  const before = readFileSync(envPath, "utf8",);
  const second = loadConfig(cwdDir,);
  expect(readFileSync(envPath, "utf8",),).toBe(before,);
  expect(() => validatePiiSafety(second,)).not.toThrow();
});

test("dev solo loadConfig seeds only SERVER_ENCRYPTION_KEY", () => {
  process.env.LOOP_LORE_RUN_MODE = "dev";
  process.env.NODE_ENV = "development";
  const config = loadConfig(cwdDir,);
  expect(config.auth.required,).toBe(false,);
  const instanceDir = resolveInstanceDir(process.env, config.server,);
  const keys = parseInstanceEnvContent(readFileSync(join(instanceDir, INSTANCE_ENV_FILE,), "utf8",),)
    .map((x,) => x.key);

  expect(keys,).toEqual(["SERVER_ENCRYPTION_KEY",],);
});

const ENV_KEYS = [
  "LOOP_LORE_RUN_MODE",
  "AUTH_REQUIRED",
  "AUTH_JWT_SECRET",
  "AUTH_CSRF_SECRET",
  "AUTH_ADMIN_USERNAME",
  "AUTH_ADMIN_PASSWORD",
  "NODE_ENV",
  "LOOP_LORE_STATE_DIR",
  "LOOP_LORE_INSTANCE",
  "LOOP_LORE_CONFIG",
  "HOST",
  "PORT",
  "NSFW_PII_SECRET",
  "NSFW_FLAG_REPORTER_HASH_SECRET",
  "NSFW_MODERATION_HMAC_SECRET",
  "TELEMETRY_PII_SECRET",
  "BYO_KEY_ENCRYPTION_KEY",
  "SERVER_ENCRYPTION_KEY",
  "ENCRYPTION_REQUIRED",
] as const;

const JWT_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef";

const scratchRoot = join(process.cwd(), ".tmp", "auth-default-test",);
mkdirSync(scratchRoot, { recursive: true, },);

let saved: Map<string, string | undefined>;
let cwdDir = "";
let stateDir = "";

beforeEach(() => {
  saved = new Map(ENV_KEYS.map((key,) => [key, process.env[key],]),);
  cwdDir = mkdtempSync(join(scratchRoot, "cwd-",),);
  stateDir = mkdtempSync(join(scratchRoot, "state-",),);
  for (const key of ENV_KEYS) { delete process.env[key]; }
  process.env.LOOP_LORE_STATE_DIR = stateDir;
  process.env.LOOP_LORE_INSTANCE = "authtest";
  resetEffectiveServerBindForTests();
},);

afterEach(() => {
  for (const [key, value,] of saved) {
    if (value === undefined) { delete process.env[key]; }
    else { process.env[key] = value; }
  }

  rmSync(cwdDir, { recursive: true, force: true, },);
  rmSync(stateDir, { recursive: true, force: true, },);
  resetEffectiveServerBindForTests();
},);

describe("auth.required environment-aware default", () => {
  test("defaultAuthRequired is false in dev run mode and true otherwise", () => {
    expect(defaultAuthRequired({ LOOP_LORE_RUN_MODE: "dev", },),).toBe(false,);
    expect(defaultAuthRequired({ LOOP_LORE_RUN_MODE: "production", },),).toBe(true,);
    expect(defaultAuthRequired({},),).toBe(true,);
  });

  test("dev run mode defaults to solo auth.required = false", () => {
    process.env.LOOP_LORE_RUN_MODE = "dev";
    process.env.NODE_ENV = "development";
    const config = loadConfig(cwdDir,);
    expect(config.auth.required,).toBe(false,);
    expect(config.encryption.serverEncryptionKey,).toMatch(/^[0-9a-f]{64}$/,);
    const instanceDir = resolveInstanceDir(process.env, config.server,);
    expect(existsSync(join(instanceDir, INSTANCE_ENV_FILE,),),).toBe(true,);
  });

  test("production defaults to auth.required = true and seeds first-start auth secrets", () => {
    process.env.NODE_ENV = "production";
    const config = loadConfig(cwdDir,);
    expect(config.auth.required,).toBe(true,);
    expect(config.auth.jwtSecret?.length ?? 0,).toBeGreaterThanOrEqual(32,);
    expect(config.auth.adminUsername,).toBe("admin",);
    expect(config.auth.adminPassword?.length ?? 0,).toBeGreaterThanOrEqual(32,);
    expect(config.encryption.serverEncryptionKey,).toMatch(/^[0-9a-f]{64}$/,);
    const instanceDir = resolveInstanceDir(process.env, config.server,);
    expect(existsSync(join(instanceDir, INSTANCE_ENV_FILE,),),).toBe(true,);
  });

  test("explicit config auth.required wins over the dev default", () => {
    process.env.LOOP_LORE_RUN_MODE = "dev";
    process.env.NODE_ENV = "development";
    writeFileSync(
      join(cwdDir, "config.yaml",),
      `auth:\n  required: true\n  jwtSecret: "${JWT_SECRET}"\n`,
    );

    const config = loadConfig(cwdDir, { skipFirstBootPromotion: true, skipInstanceEnv: true, },);
    expect(config.auth.required,).toBe(true,);
  });
});
