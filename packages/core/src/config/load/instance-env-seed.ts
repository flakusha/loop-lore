// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveInstanceSlugOrNull, resolveStateRoot, type ServerBind, type StateEnv, } from "../state-dir";
import { INSTANCE_ENV_FILE, parseInstanceEnvContent, } from "./instance-env";
import { coerceValue, } from "./parse";

export interface SeedOptions {
  skipFirstBootPromotion?: boolean;
  /** Production startup seeds the PII/BYOK secrets validated by validatePiiSafety. */
  seedProdSecrets?: boolean;
  config?: {
    auth?: {
      required?: boolean;
      jwtSecret?: string;
      csrfSecret?: string;
      adminUsername?: string;
      adminPassword?: string;
    };
    encryption?: { enabled?: boolean; required?: boolean; serverEncryptionKey?: string };
    nsfw?: { piiSecret?: string; reporterHashSecret?: string };
    observability?: { telemetry?: { piiSecret?: string } };
    byoKey?: { encryptionKey?: string };
  };
}

export function seedInstanceEnvFile(
  env: StateEnv = process.env,
  server?: ServerBind,
  config?: SeedOptions["config"],
  options?: SeedOptions,
): string[] {
  if (options?.skipFirstBootPromotion) { return []; }
  const slug = resolveInstanceSlugOrNull(env, server,);
  if (slug === null) { return []; }
  const root = resolveStateRoot(env,);
  const instanceDir = path.join(root, slug,);
  const authRequired = envFlag(env, "AUTH_REQUIRED",) || config?.auth?.required === true;

  const required: string[] = [];
  if (authRequired) {
    required.push("AUTH_JWT_SECRET", "AUTH_CSRF_SECRET", "AUTH_ADMIN_USERNAME", "AUTH_ADMIN_PASSWORD",);
  }

  // Standard-tier chats are the default and fail closed without the server
  // master key, so seed one on first start — otherwise an empty instance
  // cannot create a chat until an operator generates SERVER_ENCRYPTION_KEY by
  // hand. Config/env values still win (skipped below).
  required.push("SERVER_ENCRYPTION_KEY",);
  if (options?.seedProdSecrets) {
    // validatePiiSafety rejects missing PII secrets in production; seed them
    // into the same per-instance env file so every loadConfig() call in a boot
    // (including eager route imports) sees one stable set of values.
    required.push(
      "NSFW_PII_SECRET",
      "NSFW_FLAG_REPORTER_HASH_SECRET",
      "TELEMETRY_PII_SECRET",
      "BYO_KEY_ENCRYPTION_KEY",
    );
  }

  const filePath = path.join(instanceDir, INSTANCE_ENV_FILE,);
  let existingContent = "";
  let filePresent = false;
  const existing = new Map<string, string>();
  const existingNonBlank = new Map<string, string>();
  try {
    existingContent = fs.readFileSync(filePath, "utf8",);
    filePresent = true;
    for (const { key, value, } of parseInstanceEnvContent(existingContent,)) {
      if (!existing.has(key,)) { existing.set(key, value,); }
      if (value.trim() !== "" && !existingNonBlank.has(key,)) { existingNonBlank.set(key, value,); }
    }
  } catch {
    // File missing or unreadable — treat as a fresh instance and seed below
  }

  // resolveReporterHashSecret accepts these env fallbacks; an operator value
  // there must win over a generated reporter secret. Captured before adoption
  // writes file values into env, or a seeded NSFW_PII_SECRET would look like
  // an operator fallback.
  const reporterFallbackProvided = ["NSFW_MODERATION_HMAC_SECRET", "NSFW_PII_SECRET",]
    .some((name,) => (env[name] ?? "").trim() !== "");

  // Adopt non-blank file values for required keys so a re-boot reuses them
  // instead of regenerating (validateAuthSafety runs before the loader).
  // Process env and config values still win; nothing is written here.
  for (const key of required) {
    if (operatorProvided(config, env, key, reporterFallbackProvided,)) { continue; }
    const adopted = existingNonBlank.get(key,);
    if (adopted !== undefined) { env[key] = adopted; }
  }

  const toSeed: Array<{ key: string; value: string }> = [];
  for (const key of required) {
    if (operatorProvided(config, env, key, reporterFallbackProvided,)) { continue; }
    const fileVal = existing.get(key,);
    if (fileVal !== undefined && fileVal.trim() !== "") { continue; }
    let value = "";
    if (
      key === "NSFW_PII_SECRET" ||
      key === "NSFW_FLAG_REPORTER_HASH_SECRET" ||
      key === "TELEMETRY_PII_SECRET" ||
      key === "BYO_KEY_ENCRYPTION_KEY"
    ) { value = crypto.randomBytes(48,).toString("base64",); }

    if (key === "AUTH_JWT_SECRET" || key === "AUTH_CSRF_SECRET") {
      value = crypto.randomBytes(48,).toString("base64",);
    } else if (key === "AUTH_ADMIN_USERNAME") { value = "admin"; }
    else if (key === "AUTH_ADMIN_PASSWORD") { value = crypto.randomBytes(24,).toString("base64",); }
    else if (key === "SERVER_ENCRYPTION_KEY") { value = crypto.randomBytes(32,).toString("hex",); }

    toSeed.push({ key, value, },);
  }

  if (toSeed.length === 0) { return []; }

  try {
    fs.mkdirSync(instanceDir, { recursive: true, mode: 0o700, },);
  } catch {
    // mkdir races are harmless — the write below surfaces real failures
  }

  const toSeedMap = new Map(toSeed.map((x,) => [x.key, x.value,]),);
  const handled = new Set<string>();
  const lines: string[] = [];
  if (existingContent.trim() === "") {
    lines.push("# Auto-seeded by loop-lore on first start (mode 0600). Edit or delete freely.",);
    lines.push("# Missing keys are filled on next boot; existing values are never overwritten.",);
    for (const { key, value, } of toSeed) {
      lines.push(`${key}=${value}`,);
      handled.add(key,);
    }
  } else {
    const srcLines = existingContent.replace(/\n$/, "",).split("\n",);
    for (const line of srcLines) {
      const entry = parseInstanceEnvContent(line,)[0];
      const key = entry?.key;
      if (entry && key && toSeedMap.has(key,) && entry.value.trim() === "" && !existingNonBlank.has(key,)) {
        lines.push(`${key}=${toSeedMap.get(key,)!}`,);
        handled.add(key,);
        continue;
      }

      lines.push(line,);
    }

    const remaining = toSeed.filter((x,) => !handled.has(x.key,));
    if (remaining.length > 0) {
      lines.push("",);
      lines.push("# auto-seeded",);
      for (const { key, value, } of remaining) { lines.push(`${key}=${value}`,); }
    }
  }

  lines.push("",);
  const tmp = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(6,).toString("hex",)}`;
  let wrote = false;
  try {
    fs.writeFileSync(tmp, lines.join("\n",), { mode: 0o600, },);
    try {
      fs.chmodSync(tmp, 0o600,);
    } catch {
      // chmod best-effort — writeFileSync already created the file 0600
    }

    if (filePresent) {
      fs.renameSync(tmp, filePath,);
      wrote = true;
    } else {
      try {
        fs.linkSync(tmp, filePath,);
        wrote = true;
      } catch (error) {
        if ((error as { code?: string }).code !== "EEXIST") { throw error; }
      }
    }
  } catch (error) {
    process.stderr.write(`loop-lore: could not seed instance env file at ${filePath}: ${(error as Error).message}\n`,);
    return [];
  } finally {
    try {
      fs.unlinkSync(tmp,);
    } catch {
      // temp cleanup — nothing to recover
    }
  }

  try {
    fs.chmodSync(filePath, 0o600,);
  } catch {
    // chmod best-effort — content is already persisted
  }

  if (wrote && existingContent.trim() === "") {
    process.stderr.write(
      `loop-lore: auto-seeded instance env file at ${filePath} with keys: ${toSeed.map((x,) => x.key).join(", ",)}\n`,
    );
  }

  let finalContent = "";
  try {
    finalContent = fs.readFileSync(filePath, "utf8",);
  } catch {
    // Final read is optional — env adoption above already captured the values
  }

  const finalValues = new Map<string, string>();
  for (const { key, value, } of parseInstanceEnvContent(finalContent,)) {
    if (!finalValues.has(key,)) { finalValues.set(key, value,); }
  }

  for (const key of required) {
    const value = finalValues.get(key,);
    if (value !== undefined && value.trim() !== "" && (env[key] === undefined || env[key] === "")) {
      env[key] = value;
    }
  }

  return wrote ? toSeed.map((x,) => x.key) : [];
}

/**
 * True when the operator already supplies a value for `key`: process env,
 * explicit config, or a reporter-hash env fallback captured before adoption.
 * @param config - explicit config values
 * @param env - environment to inspect
 * @param key - seeded env key
 * @param reporterFallbackProvided - an operator reporter fallback env was set
 * @returns whether seeding must skip the key
 */
function operatorProvided(
  config: SeedOptions["config"],
  env: StateEnv,
  key: string,
  reporterFallbackProvided: boolean,
): boolean {
  if (env[key] !== undefined && env[key] !== "") { return true; }
  if (configValue(config, key,)) { return true; }
  return key === "NSFW_FLAG_REPORTER_HASH_SECRET" && reporterFallbackProvided;
}

function configValue(config: SeedOptions["config"], key: string,): string | undefined {
  if (!config) { return undefined; }
  if (key === "AUTH_JWT_SECRET") { return config.auth?.jwtSecret; }
  if (key === "AUTH_CSRF_SECRET") { return config.auth?.csrfSecret; }
  if (key === "AUTH_ADMIN_USERNAME") { return config.auth?.adminUsername; }
  if (key === "AUTH_ADMIN_PASSWORD") { return config.auth?.adminPassword; }
  if (key === "SERVER_ENCRYPTION_KEY") { return config.encryption?.serverEncryptionKey; }
  if (key === "NSFW_PII_SECRET") { return config.nsfw?.piiSecret; }
  if (key === "NSFW_FLAG_REPORTER_HASH_SECRET") { return config.nsfw?.reporterHashSecret; }
  if (key === "TELEMETRY_PII_SECRET") { return config.observability?.telemetry?.piiSecret; }
  if (key === "BYO_KEY_ENCRYPTION_KEY") { return config.byoKey?.encryptionKey; }
  return undefined;
}

// Same boolean spellings the config env overrides accept (true/1/on/yes).
function envFlag(env: StateEnv, key: string,): boolean {
  const value = env[key];
  if (value === undefined || value.trim() === "") { return false; }
  return coerceValue(value, "boolean",) === true;
}
