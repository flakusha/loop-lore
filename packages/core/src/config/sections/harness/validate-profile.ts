// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/sections/harness/validate-profile.ts — ACP profile semantic validation
//
// Semantic validation the JSON schema cannot express: unknown tier keys,
// non-`provider/id` models, duplicate profile names.

import { type Stats, statSync, } from "node:fs";
import { isAbsolute, resolve, } from "node:path";
import {
  type AcpProfileConfig,
  HARNESS_AUTH_MODES,
  HARNESS_CAPABILITIES,
  HARNESS_FLAVORS,
  HARNESS_TIERS,
  HARNESS_TRANSPORTS,
  type HarnessConfig,
  HarnessFsRootRequiredError,
  type HarnessTierId,
} from "../../schema/harness";

/**
 * A concrete ACP model id: `provider/id` — the only shape ACP accepts via
 * `session/set_config_option`. Role aliases (`@smol`) never appear on the
 * wire, so they are rejected here instead of rotting until dispatch time.
 * @param model
 */
export function isConcreteModelId(model: string,): boolean {
  return model.length > 0 && !model.startsWith("@",) && /^[^/]+\/[^/]+$/.test(model,);
}

/**
 * Validate the `harness.acp.profiles` list after defaults are applied.
 * @param acp - the `harness.acp` sub-config to check
 * @throws {Error} If any profile is malformed: duplicate name, empty command,
 * unknown tier key, missing/invalid tier model, unknown capability, a
 * non-numeric limit, reserved alias name, unsupported transport, or a
 * non-boolean ToS acknowledgement flag, or an fs-capable profile without a
 * `sandboxRoot`.
 */
export function validateAcpProfiles(acp: HarnessConfig["acp"],): void {
  if (!acp.enabled) { return; }
  const seen = new Set<string>();
  for (const p of acp.profiles) { validateProfile(p, seen,); }
}

/**
 * Validate one profile entry.
 * @param p - profile config
 * @param seen - names already observed (for duplicate detection)
 * @throws {Error} If the profile is malformed (see {@link validateAcpProfiles}).
 */
function validateProfile(p: AcpProfileConfig, seen: Set<string>,): void {
  if (typeof p.name !== "string" || p.name.trim() === "") {
    throw new Error("harness.acp.profiles[] entry is missing a name",);
  }

  if (p.name === "default") {
    throw new Error("harness.acp.profiles: default is reserved for implicit failover and cannot name a profile",);
  }

  if (seen.has(p.name,)) {
    throw new Error(`harness.acp.profiles: duplicate profile name "${p.name}"`,);
  }

  seen.add(p.name,);
  if (p.harness !== undefined && !HARNESS_FLAVORS.includes(p.harness,)) {
    throw new Error(
      `harness.acp.profiles["${p.name}"]: unknown harness flavor "${p.harness}" (allowed: ${
        HARNESS_FLAVORS.join(", ",)
      })`,
    );
  }

  if (p.transport !== undefined && !HARNESS_TRANSPORTS.includes(p.transport,)) {
    throw new Error(
      `harness.acp.profiles["${p.name}"].transport "${
        String(p.transport,)
      }" is not implemented (only "acp" is supported)`,
    );
  }

  if (p.strategy !== undefined && p.strategy !== "failover") {
    throw new Error(
      `harness.acp.profiles["${p.name}"]: strategy "${p
        .strategy as string}" is not implemented (only "failover" is supported)`,
    );
  }

  if (
    !Array.isArray(p.command,) || p.command.length === 0 || p.command.some((c,) => typeof c !== "string" || c === "")
  ) {
    throw new Error(`harness.acp.profiles["${p.name}"]: command must be a non-empty argv array of strings`,);
  }

  const tierKeys = Object.keys(p.tiers ?? {},);
  if (tierKeys.length === 0) {
    throw new Error(`harness.acp.profiles["${p.name}"]: at least one tier (good/fast) is required`,);
  }

  for (const key of tierKeys) {
    if (!HARNESS_TIERS.includes(key as HarnessTierId,)) {
      throw new Error(
        `harness.acp.profiles["${p.name}"]: unknown tier key "${key}" (allowed: ${HARNESS_TIERS.join(", ",)})`,
      );
    }

    validateTier(p.name, key as HarnessTierId, p.tiers[key as HarnessTierId],);
  }

  if (p.limits !== undefined) { validateLimits(p.name, p.limits,); }

  if (
    p.bwrapPath !== undefined &&
    (typeof p.bwrapPath !== "string" || p.bwrapPath.trim() === "" || !isAbsolute(p.bwrapPath,))
  ) {
    throw new Error(`harness.acp.profiles["${p.name}"].bwrapPath must be a non-empty absolute path`,);
  }

  if (p.fs !== false && p.sandboxRoot === undefined) { throw new HarnessFsRootRequiredError(p.name,); }
  if (p.sandboxRoot !== undefined) { validateSandboxRoot(p.name, p.sandboxRoot,); }

  if (
    p.protocolVersion !== undefined &&
    (!Number.isInteger(p.protocolVersion,) || p.protocolVersion < 1 || p.protocolVersion > 2)
  ) {
    throw new Error(
      `harness.acp.profiles["${p.name}"].protocolVersion must be 1 or 2`,
    );
  }

  if (p.mcpServers !== undefined) { validateMcpServers(p.name, p.mcpServers,); }

  if (p.additionalDirectories !== undefined) { validateAdditionalDirectories(p.name, p.additionalDirectories,); }

  if (p.mode !== undefined && (typeof p.mode !== "string" || p.mode.trim() === "")) {
    throw new Error(
      `harness.acp.profiles["${p.name}"].mode must be a non-empty string`,
    );
  }

  if (p.tosGrayzoneAcknowledged !== undefined && typeof p.tosGrayzoneAcknowledged !== "boolean") {
    throw new Error(
      `harness.acp.profiles["${p.name}"].tosGrayzoneAcknowledged must be a boolean`,
    );
  }

  if (
    p.generationProvider !== undefined &&
    (typeof p.generationProvider !== "string" || p.generationProvider.trim() === "")
  ) {
    throw new Error(
      `harness.acp.profiles["${p.name}"].generationProvider must be a non-empty string`,
    );
  }

  if (p.authMode !== undefined && !HARNESS_AUTH_MODES.includes(p.authMode,)) {
    throw new Error(
      `harness.acp.profiles["${p.name}"]: unknown authMode "${p.authMode}" (allowed: ${
        HARNESS_AUTH_MODES.join(", ",)
      })`,
    );
  }
}

/**
 * Validate one tier mapping.
 * @param name - profile name (for the error message)
 * @param tier - tier key
 * @param tierCfg - the tier's config
 * @throws {Error} If the model id or capability list is invalid.
 */
function validateTier(name: string, tier: HarnessTierId, tierCfg: AcpProfileConfig["tiers"][HarnessTierId],): void {
  if (!tierCfg || typeof tierCfg.model !== "string" || !isConcreteModelId(tierCfg.model,)) {
    throw new Error(
      `harness.acp.profiles["${name}"].tiers.${tier}.model must be a concrete "provider/id" model id (role aliases like "@smol" are not valid over ACP)`,
    );
  }

  const caps = tierCfg.capabilities ?? [];
  if (!Array.isArray(caps,) || caps.some((c,) => !HARNESS_CAPABILITIES.includes(c,))) {
    throw new Error(
      `harness.acp.profiles["${name}"].tiers.${tier}.capabilities must be a subset of [${
        HARNESS_CAPABILITIES.join(", ",)
      }]`,
    );
  }
}

/**
 * Validate one profile's sandbox root: an existing directory, no traversal.
 * Fail closed at config load — a root that does not exist (or is not a
 * directory) would make every permission ask judge paths against a
 * non-existent scope, so the config must not load with one.
 * @param name - profile name (for the error message)
 * @param root - the configured sandbox root
 * @throws {Error} If the root is empty, carries a `..` segment, does not
 *   exist, or is not a directory.
 */
function validateSandboxRoot(name: string, root: string,): void {
  if (typeof root !== "string" || root.trim() === "") {
    throw new Error(`harness.acp.profiles["${name}"].sandboxRoot must be a non-empty path`,);
  }

  if (root.split(/[\\/]+/,).includes("..",)) {
    throw new Error(
      `harness.acp.profiles["${name}"].sandboxRoot must not contain ".." traversal (got "${root}")`,
    );
  }

  const resolved = resolve(root,);
  let stats: Stats;
  try {
    stats = statSync(resolved,);
  } catch {
    throw new Error(
      `harness.acp.profiles["${name}"].sandboxRoot "${root}" does not exist (resolved to "${resolved}")`,
    );
  }

  if (!stats.isDirectory()) {
    throw new Error(`harness.acp.profiles["${name}"].sandboxRoot "${root}" is not a directory`,);
  }
}

/**
 * Validate one profile's MCP servers: non-empty name/command per entry, with
 * string argv and `{name,value}` env entries when present.
 * @param name - profile name (for the error message)
 * @param servers - the configured servers
 * @throws {Error} If the list or an entry is malformed.
 */
function validateMcpServers(name: string, servers: AcpProfileConfig["mcpServers"],): void {
  if (!Array.isArray(servers,)) {
    throw new Error(`harness.acp.profiles["${name}"].mcpServers must be an array`,);
  }

  for (const entry of servers) { validateMcpServer(name, entry,); }
}

/**
 * Validate one MCP server entry.
 * @param name - profile name (for the error message)
 * @param entry - the server entry
 * @throws {Error} If the entry is malformed.
 */
function validateMcpServer(name: string, entry: NonNullable<AcpProfileConfig["mcpServers"]>[number],): void {
  const prefix = `harness.acp.profiles["${name}"].mcpServers[]`;
  if (typeof entry?.name !== "string" || entry.name.trim() === "") {
    throw new Error(`${prefix} entry is missing a non-empty name`,);
  }

  if (typeof entry?.command !== "string" || entry.command === "") {
    throw new Error(`${prefix} "${entry.name}" is missing a command`,);
  }

  if (entry.args !== undefined && (!Array.isArray(entry.args,) || entry.args.some((a,) => typeof a !== "string"))) {
    throw new Error(`${prefix} "${entry.name}".args must be a string array`,);
  }

  if (
    entry.env !== undefined && (!Array.isArray(entry.env,) ||
      entry.env.some((e,) => typeof e?.name !== "string" || typeof e?.value !== "string"))
  ) {
    throw new Error(`${prefix} "${entry.name}".env must be a {name,value} array`,);
  }
}

/**
 * Validate one profile's additional directories: every entry an absolute
 * path. Fail closed at config load — the adapter also rejects a relative
 * entry before `session/new` goes out (defense in depth).
 * @param name - profile name (for the error message)
 * @param dirs - the configured roots
 * @throws {Error} If an entry is empty or not absolute.
 */
function validateAdditionalDirectories(name: string, dirs: AcpProfileConfig["additionalDirectories"],): void {
  if (!Array.isArray(dirs,)) {
    throw new Error(`harness.acp.profiles["${name}"].additionalDirectories must be an array`,);
  }

  for (const dir of dirs) {
    if (typeof dir !== "string" || dir.trim() === "") {
      throw new Error(`harness.acp.profiles["${name}"].additionalDirectories must be non-empty paths`,);
    }

    if (!isAbsolute(dir,)) {
      throw new Error(
        `harness.acp.profiles["${name}"].additionalDirectories must be absolute (got "${dir}")`,
      );
    }
  }
}

/**
 * Validate profile limits.
 * @param name - profile name
 * @param limits - the limits block
 * @throws {Error} If a limit is not a positive finite number.
 */
function validateLimits(name: string, limits: NonNullable<AcpProfileConfig["limits"]>,): void {
  for (const key of ["rpm", "tokensPerDay",] as const) {
    const v = limits[key];
    if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v,) || v <= 0)) {
      throw new Error(`harness.acp.profiles["${name}"].limits.${key} must be a positive number`,);
    }
  }
}
