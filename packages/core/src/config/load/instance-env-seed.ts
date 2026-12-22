// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveInstanceSlugOrNull, resolveStateRoot, type ServerBind, type StateEnv, } from "../state-dir";
import { INSTANCE_ENV_FILE, parseInstanceEnvContent, } from "./instance-env";

export interface SeedOptions {
  skipFirstBootPromotion?: boolean;
  config?: {
    auth?: {
      required?: boolean;
      jwtSecret?: string;
      csrfSecret?: string;
      adminUsername?: string;
      adminPassword?: string;
    };
    encryption?: { enabled?: boolean };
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
  const authRequired = env.AUTH_REQUIRED === "true" || config?.auth?.required === true;
  const encryptionEnabled = env.ENCRYPTION_ENABLED === "true" || config?.encryption?.enabled === true;

  const required: string[] = [];
  if (authRequired) {
    required.push("AUTH_JWT_SECRET", "AUTH_CSRF_SECRET", "AUTH_ADMIN_USERNAME", "AUTH_ADMIN_PASSWORD",);
  }
  if (encryptionEnabled) { required.push("SERVER_ENCRYPTION_KEY",); }
  if (required.length === 0) { return []; }

  const filePath = path.join(instanceDir, INSTANCE_ENV_FILE,);
  let existingContent = "";
  let filePresent = false;
  const existing = new Map<string, string>();
  try {
    existingContent = fs.readFileSync(filePath, "utf8",);
    filePresent = true;
    for (const { key, value, } of parseInstanceEnvContent(existingContent,)) { existing.set(key, value,); }
  } catch {}

  const toSeed: Array<{ key: string; value: string }> = [];
  for (const key of required) {
    if (env[key] !== undefined && env[key] !== "") { continue; }
    const cfgVal = configValue(config, key,);
    if (cfgVal) { continue; }
    const fileVal = existing.get(key,);
    if (fileVal !== undefined && fileVal.trim() !== "") { continue; }
    let value = "";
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
  } catch {}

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
      const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=/,);
      if (m && m[1] && toSeedMap.has(m[1],)) {
        const cur = line.split("=", 2,)[1] ?? "";
        if (cur.trim() === "") {
          lines.push(`${m[1]}=${toSeedMap.get(m[1],)!}`,);
          handled.add(m[1]!,);
          continue;
        }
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
    } catch {}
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
    console.warn(`loop-lore: could not seed instance env file at ${filePath}: ${(error as Error).message}`,);
    return [];
  } finally {
    try {
      fs.unlinkSync(tmp,);
    } catch {}
  }
  try {
    fs.chmodSync(filePath, 0o600,);
  } catch {}

  if (wrote && existingContent.trim() === "") {
    console.warn(
      `loop-lore: auto-seeded instance env file at ${filePath} with keys: ${toSeed.map((x,) => x.key).join(", ",)}`,
    );
  }

  let finalContent = "";
  try {
    finalContent = fs.readFileSync(filePath, "utf8",);
  } catch {}
  const finalValues = new Map(parseInstanceEnvContent(finalContent,).map((x,) => [x.key, x.value,]),);
  for (const key of required) {
    const value = finalValues.get(key,);
    if (value !== undefined && value.trim() !== "" && (env[key] === undefined || env[key] === "")) {
      env[key] = value;
    }
  }
  return wrote ? toSeed.map((x,) => x.key) : [];
}

function configValue(config: SeedOptions["config"], key: string,): string | undefined {
  if (!config) { return undefined; }
  if (key === "AUTH_JWT_SECRET") { return config.auth?.jwtSecret; }
  if (key === "AUTH_CSRF_SECRET") { return config.auth?.csrfSecret; }
  if (key === "AUTH_ADMIN_USERNAME") { return config.auth?.adminUsername; }
  if (key === "AUTH_ADMIN_PASSWORD") { return config.auth?.adminPassword; }
  return undefined;
}
