// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// packages/core/src/config/load/upgrade-config.ts — boot wiring for config upgrades

import fs from "node:fs";
import path from "node:path";
import { getLogger, } from "../../logger";
import type { Logger, } from "../../logger/types";
import { FIRST_BOOT_FILE, generatePiiSecret, } from "./first-boot";
import { parseFileContent, setByPath, } from "./parse";
import {
  appendMissingYamlKeys,
  fillMissingConfigPaths,
  mergeMissingConfigKeys,
  readConfigPath,
} from "./upgrade-merge";

/**
 * Keys owned by the first-boot promotion file (renderFirstBootYaml). The
 * promotion contract is the secret subset, not the full schema: comparing a
 * secrets-only file against every binary default would rewrite it on every
 * boot. A new required secret is therefore the version-bump signal.
 */
export const PROMOTED_SECRET_PATHS = [
  "nsfw.piiSecret",
  "nsfw.reporterHashSecret",
  "observability.telemetry.piiSecret",
  "byoKey.encryptionKey",
] as const;

interface AtomicWriteOptions {
  target: string;
  content: string;
  mode: number;
}

interface ConfigUpgradeWriter {
  /**
   * Replace the target atomically, preserving its mode.
   * @throws If the write fails; the original file is left untouched.
   */
  write(options: AtomicWriteOptions,): void;
}

/**
 * Same-directory temp + rename writer, matching the first-boot promotion
 * convention (0600 temp, fsync, final chmod to the original mode).
 * @returns A writer backed by the local filesystem.
 */
export function createFsConfigUpgradeWriter(): ConfigUpgradeWriter {
  return {
    write({ target, content, mode, }: AtomicWriteOptions,) {
      const temp = `${target}.${process.pid}.upgrade.tmp`;
      try {
        const descriptor = fs.openSync(temp, "wx", 0o600,);
        try {
          fs.writeSync(descriptor, content,);
          fs.fsyncSync(descriptor,);
        } finally {
          fs.closeSync(descriptor,);
        }

        fs.chmodSync(temp, mode,);
        fs.renameSync(temp, target,);
      } catch (error) {
        fs.rmSync(temp, { force: true, },);
        throw error;
      }
    },
  };
}

function isSuppliedInMemory(config: object | undefined, keyPath: string,): boolean {
  if (config === undefined) { return false; }
  const value = readConfigPath(config, keyPath,);
  return value.found && typeof value.value === "string" && value.value.length > 0;
}

interface UpgradePromotedConfigOptions {
  /** Project root that owns config.local.yaml. */
  directory: string;
  /** Loaded config, used to skip keys already supplied by env or an operator file. */
  inMemoryConfig?: object;
  /** Injected writer, used by tests to simulate a failed atomic write. */
  writer?: ConfigUpgradeWriter;
  /** Deterministic secrets for missing keys, keyed by dot path. */
  secrets?: Readonly<Record<string, string>>;
  /** Logger override (defaults to the config-module child logger). */
  logger?: Pick<Logger, "info" | "warn">;
}

export interface UpgradePromotedConfigResult {
  addedKeys: string[];
  /** Merged values for the added keys, for in-memory application at boot. */
  merged: Record<string, unknown>;
}

/**
 * Add promotion-owned keys missing from a newer binary to the existing
 * config.local.yaml. No-op when every promoted key is present; a failed write
 * is logged and the original file stays usable.
 * @param options - Project root and optional injected writer/secrets/logger.
 * @returns Added dot paths and their values (empty when nothing changed).
 */
export function upgradePromotedConfig(
  { directory, inMemoryConfig, writer, secrets, logger, }: UpgradePromotedConfigOptions,
): UpgradePromotedConfigResult {
  const log = logger ?? getLogger().child({ module: "config", },);
  const unchanged: UpgradePromotedConfigResult = { addedKeys: [], merged: {}, };
  const target = path.join(directory, FIRST_BOOT_FILE,);
  if (!fs.existsSync(target,)) { return unchanged; }

  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(target,);
  } catch (error) {
    log.warn("config upgrade: cannot stat promotion file", { error: String(error,), },);
    return unchanged;
  }

  if (stat.isSymbolicLink() || stat.size === 0) { return unchanged; }

  let original: string;
  try {
    original = fs.readFileSync(target, "utf8",);
  } catch (error) {
    log.warn("config upgrade: cannot read promotion file", { error: String(error,), },);
    return unchanged;
  }

  let parsed: unknown;
  try {
    parsed = parseFileContent(original, "yaml",);
  } catch (error) {
    log.warn("config upgrade: promotion file is not valid YAML", { error: String(error,), },);
    return unchanged;
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed,)) { return unchanged; }

  const defaults: Record<string, unknown> = {};
  for (const keyPath of PROMOTED_SECRET_PATHS) {
    if (readConfigPath(parsed, keyPath,).found || isSuppliedInMemory(inMemoryConfig, keyPath,)) { continue; }
    const secret = secrets?.[keyPath] ?? generatePiiSecret();
    setByPath(defaults, keyPath, secret,);
  }

  if (Object.keys(defaults,).length === 0) { return unchanged; }

  const { merged, addedKeys, } = mergeMissingConfigKeys({ defaults, existing: parsed, },);
  if (addedKeys.length === 0) { return unchanged; }

  const added: Record<string, unknown> = {};
  for (const keyPath of addedKeys) {
    const value = readConfigPath(merged, keyPath,);
    if (value.found) { setByPath(added, keyPath, value.value,); }
  }

  const content = appendMissingYamlKeys({ original, added, },);
  const activeWriter = writer ?? createFsConfigUpgradeWriter();
  try {
    activeWriter.write({ target, content, mode: stat.mode & 0o777, },);
  } catch (error) {
    log.warn("config upgrade failed; original config kept", { error: String(error,), },);
    return unchanged;
  }

  log.info(`config upgraded: ${addedKeys.length} keys added`, { keys: addedKeys, },);
  return { addedKeys, merged, };
}

/**
 * Apply newly added promotion keys to an in-memory config without overwriting
 * values supplied by env or an operator config file.
 * @param options - Loaded config, upgrade result and added paths.
 * @returns A fresh config with only the absent paths filled.
 */
export function applyConfigUpgrade<T extends object,>(
  { config, upgraded, }: { config: T; upgraded: UpgradePromotedConfigResult },
): T {
  return fillMissingConfigPaths({ target: config, source: upgraded.merged, paths: upgraded.addedKeys, },) as T;
}
