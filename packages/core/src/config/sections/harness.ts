// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 550
// src/config/sections/harness.ts — external-harness config section
//
// Defaults + section class + JSON-schema meta for `harness.acp`, plus the
// semantic validation the JSON schema cannot express (unknown tier keys,
// non-`provider/id` models, duplicate profile names).

import { type Stats, statSync, } from "node:fs";
import { isAbsolute, resolve, } from "node:path";
import {
  type AcpProfileConfig,
  HARNESS_AUTH_MODES,
  HARNESS_CAPABILITIES,
  HARNESS_FLAVORS,
  HARNESS_TIERS,
  HARNESS_TRANSCRIPT_SOURCE_KINDS,
  HARNESS_TRANSPORTS,
  type HarnessConfig,
  HarnessFsRootRequiredError,
  type HarnessQueueConfig,
  type HarnessQueueRateLimitPolicy,
  type HarnessTierId,
  type HarnessTranscriptsConfig,
  type HarnessTranscriptSourceConfig,
} from "../schema/harness";

/** Hard ceiling for transcript file reads (16 MiB). */
export const HARNESS_TRANSCRIPT_MAX_BYTES_CEILING = 16 * 1024 * 1024;

/** Hard ceiling for queue maxConcurrent to prevent accidental local overload. */
export const HARNESS_QUEUE_MAX_CONCURRENT_CEILING = 32;

/** Default bounded retry budget for rate-limit-classified harness queue failures. */
export const HARNESS_QUEUE_RATE_LIMIT_DEFAULTS = {
  urgent: {
    enabled: true,
    maxAttempts: 3,
    baseDelayMs: 500,
    maxDelayMs: 5_000,
    jitterRatio: 0.2,
    respectResetAt: true,
    maxTotalWaitMs: 15_000,
  },
  normal: {
    enabled: true,
    maxAttempts: 3,
    baseDelayMs: 1_000,
    maxDelayMs: 30_000,
    jitterRatio: 0.2,
    respectResetAt: true,
    maxTotalWaitMs: 120_000,
  },
  background: {
    enabled: true,
    maxAttempts: 4,
    baseDelayMs: 2_000,
    maxDelayMs: 120_000,
    jitterRatio: 0.2,
    respectResetAt: true,
    maxTotalWaitMs: 600_000,
  },
} as const;

/** Defaults: harness integration is opt-in and empty; the repo-access tier is off. */
export const HARNESS_DEFAULTS: HarnessConfig = {
  acp: {
    enabled: false,
    profiles: [],
  },
  repoAccess: { enabled: false, },
  transcripts: {
    enabled: false,
    maxBytes: 1024 * 1024,
    maxTurns: 200,
    redaction: { mode: "strict", redactSecrets: true, redactAbsoluteHomePaths: true, },
    sources: [],
  },
  queue: {
    maxConcurrent: 2,
    rateLimit: structuredClone(HARNESS_QUEUE_RATE_LIMIT_DEFAULTS,),
  },
};

/** Default breaker threshold when a profile omits `health`. */
export const HARNESS_DEFAULT_MAX_CONSECUTIVE_FAILURES = 3;

/** Default open-breaker cooldown when a profile omits `health`. */
export const HARNESS_DEFAULT_COOLDOWN_MS = 300_000;

/** */
export class HarnessSection {
  acp = structuredClone(HARNESS_DEFAULTS.acp,);
  repoAccess = structuredClone(HARNESS_DEFAULTS.repoAccess,);
  transcripts = structuredClone(HARNESS_DEFAULTS.transcripts,);
  queue = structuredClone(HARNESS_DEFAULTS.queue,);

  /**
   * @param overrides
   */
  constructor(overrides?: Partial<HarnessSection>,) {
    Object.assign(this, overrides,);
  }
}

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
 * Validate `harness.transcripts` after defaults are applied.
 * Absence means disabled. When enabled, sources must be allowlisted, roots
 * absolute/existing dirs with no traversal, and caps bounded.
 * @param transcripts - the `harness.transcripts` sub-config to check
 * @throws {Error} If the config is malformed or unsafe.
 */
export function validateHarnessTranscripts(transcripts: HarnessTranscriptsConfig | undefined,): void {
  if (!transcripts || !transcripts.enabled) { return; }
  if (typeof transcripts.enabled !== "boolean") {
    throw new Error("harness.transcripts.enabled must be a boolean",);
  }
  if (
    !Number.isInteger(transcripts.maxBytes,) || transcripts.maxBytes <= 0 ||
    transcripts.maxBytes > HARNESS_TRANSCRIPT_MAX_BYTES_CEILING
  ) {
    throw new Error(
      `harness.transcripts.maxBytes must be a positive integer <= ${HARNESS_TRANSCRIPT_MAX_BYTES_CEILING}`,
    );
  }
  if (!Number.isInteger(transcripts.maxTurns,) || transcripts.maxTurns <= 0 || transcripts.maxTurns > 10_000) {
    throw new Error("harness.transcripts.maxTurns must be a positive integer <= 10000",);
  }
  const redaction = transcripts.redaction;
  if (!redaction || typeof redaction !== "object") {
    throw new Error("harness.transcripts.redaction is required",);
  }
  if (redaction.mode !== "strict") {
    throw new Error('harness.transcripts.redaction.mode must be "strict"',);
  }
  if (redaction.redactSecrets !== true) {
    throw new Error("harness.transcripts.redaction.redactSecrets must be true",);
  }
  if (redaction.redactAbsoluteHomePaths !== true) {
    throw new Error("harness.transcripts.redaction.redactAbsoluteHomePaths must be true",);
  }
  if (!Array.isArray(transcripts.sources,)) {
    throw new Error("harness.transcripts.sources must be an array",);
  }
  const seenKinds = new Set<string>();
  for (const source of transcripts.sources as HarnessTranscriptSourceConfig[]) {
    validateTranscriptSource(source, seenKinds,);
  }
}

/**
 * Validate one external transcript source entry.
 * @param source - source config
 * @param seenKinds - kinds already observed (for duplicate detection)
 * @throws {Error} If the source is malformed or unsafe.
 */
function validateTranscriptSource(source: HarnessTranscriptSourceConfig, seenKinds: Set<string>,): void {
  if (!source || typeof source !== "object") {
    throw new Error("harness.transcripts.sources[] entry must be an object",);
  }
  if (!HARNESS_TRANSCRIPT_SOURCE_KINDS.includes(source.kind,)) {
    throw new Error(
      `harness.transcripts.sources[]: unknown kind "${String((source as { kind?: unknown }).kind,)}" (allowed: ${
        HARNESS_TRANSCRIPT_SOURCE_KINDS.join(", ",)
      })`,
    );
  }
  if (seenKinds.has(source.kind,)) {
    throw new Error(`harness.transcripts.sources: duplicate source kind "${source.kind}"`,);
  }
  seenKinds.add(source.kind,);
  if (typeof source.enabled !== "boolean") {
    throw new Error(`harness.transcripts.sources["${source.kind}"].enabled must be a boolean`,);
  }
  if (!Array.isArray(source.roots,)) {
    throw new Error(`harness.transcripts.sources["${source.kind}"].roots must be an array`,);
  }
  const seenRoots = new Set<string>();
  for (const root of source.roots) {
    validateTranscriptRoot(source.kind, root, seenRoots,);
  }
}

/**
 * Validate one transcript root path: absolute, no traversal, existing directory.
 * Realpath confinement is enforced again at use time.
 * @param kind - source kind (for the error message)
 * @param root - configured root path
 * @param seenRoots - roots already observed for this source
 * @throws {Error} If the root is malformed or unsafe.
 */
function validateTranscriptRoot(kind: string, root: string, seenRoots: Set<string>,): void {
  if (typeof root !== "string" || root.trim() === "") {
    throw new Error(`harness.transcripts.sources["${kind}"].roots must contain non-empty paths`,);
  }
  if (!isAbsolute(root,)) {
    throw new Error(`harness.transcripts.sources["${kind}"].roots must be absolute (got "${root}")`,);
  }
  if (root.split(/[\\/]+/,).includes("..",)) {
    throw new Error(`harness.transcripts.sources["${kind}"].roots must not contain ".." traversal (got "${root}")`,);
  }
  const resolved = resolve(root,);
  if (seenRoots.has(resolved,)) {
    throw new Error(`harness.transcripts.sources["${kind}"].roots contains duplicate root "${root}"`,);
  }
  seenRoots.add(resolved,);
  let stats: Stats;
  try {
    stats = statSync(resolved,);
  } catch {
    throw new Error(
      `harness.transcripts.sources["${kind}"].roots entry "${root}" does not exist (resolved to "${resolved}")`,
    );
  }
  if (!stats.isDirectory()) {
    throw new Error(`harness.transcripts.sources["${kind}"].roots entry "${root}" is not a directory`,);
  }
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
 * Validate `harness.queue` after defaults are applied.
 * Missing queue config means "use defaults" (maxConcurrent 2, rate-limit enabled
 * for rate-limit-class failures only). Validation is intentionally strict so a
 * bad retry budget cannot spin the queue.
 * @param queue - the queue sub-config to check
 * @throws {Error} If the queue config is malformed.
 */
export function validateHarnessQueue(queue: HarnessQueueConfig | undefined,): void {
  if (queue === undefined) { return; }
  if (
    !Number.isInteger(queue.maxConcurrent,) || queue.maxConcurrent < 1 ||
    queue.maxConcurrent > HARNESS_QUEUE_MAX_CONCURRENT_CEILING
  ) {
    throw new Error(
      `harness.queue.maxConcurrent must be an integer between 1 and ${HARNESS_QUEUE_MAX_CONCURRENT_CEILING}`,
    );
  }
  if (!queue.rateLimit || typeof queue.rateLimit !== "object") {
    throw new Error("harness.queue.rateLimit must be an object",);
  }
  for (const urgency of ["urgent", "normal", "background",] as const) {
    validateQueueRateLimitPolicy(`harness.queue.rateLimit.${urgency}`, queue.rateLimit[urgency],);
  }
}

/**
 * Validate one urgency-class rate-limit retry policy.
 * @param path - config path for error messages
 * @param policy - policy to validate
 * @throws {Error} If the policy is malformed.
 */
function validateQueueRateLimitPolicy(path: string, policy: HarnessQueueRateLimitPolicy | undefined,): void {
  if (!policy || typeof policy !== "object") {
    throw new Error(`${path} must be an object`,);
  }
  if (typeof policy.enabled !== "boolean") {
    throw new Error(`${path}.enabled must be a boolean`,);
  }
  if (!Number.isInteger(policy.maxAttempts,) || policy.maxAttempts < 1 || policy.maxAttempts > 20) {
    throw new Error(`${path}.maxAttempts must be an integer between 1 and 20`,);
  }
  if (!Number.isInteger(policy.baseDelayMs,) || policy.baseDelayMs < 0) {
    throw new Error(`${path}.baseDelayMs must be a non-negative integer`,);
  }
  if (!Number.isInteger(policy.maxDelayMs,) || policy.maxDelayMs < 0) {
    throw new Error(`${path}.maxDelayMs must be a non-negative integer`,);
  }
  if (policy.baseDelayMs > policy.maxDelayMs) {
    throw new Error(`${path}.baseDelayMs must be <= ${path}.maxDelayMs`,);
  }
  if (
    typeof policy.jitterRatio !== "number" || !Number.isFinite(policy.jitterRatio,) || policy.jitterRatio < 0 ||
    policy.jitterRatio > 1
  ) {
    throw new Error(`${path}.jitterRatio must be a finite number between 0 and 1`,);
  }
  if (typeof policy.respectResetAt !== "boolean") {
    throw new Error(`${path}.respectResetAt must be a boolean`,);
  }
  if (!Number.isInteger(policy.maxTotalWaitMs,) || policy.maxTotalWaitMs < 0) {
    throw new Error(`${path}.maxTotalWaitMs must be a non-negative integer`,);
  }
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

/** JSON-schema metadata for the `harness` section. */
export const harnessMeta = {
  type: "object" as const,
  description: "External harness integration (ACP-speaking agents: omp, opencode, ...)",
  properties: {
    acp: {
      type: "object",
      description: "ACP harness profiles (per-process stdio JSON-RPC agents)",
      properties: {
        enabled: { type: "boolean", default: false, description: "Enable the ACP harness integration", },
        profiles: {
          type: "array",
          description: "External harness profiles in failover preference order",
          items: {
            type: "object",
            properties: {
              name: { type: "string", description: "loop-lore-local profile id (unique)", },
              harness: {
                type: "string",
                enum: [...HARNESS_FLAVORS,],
                default: "omp",
                description: "Which shipped ACP adapter speaks this profile (default omp)",
              },
              transport: {
                type: "string",
                enum: [...HARNESS_TRANSPORTS,],
                default: "acp",
                description: "Driver transport for this profile (only ACP stdio is implemented)",
              },
              command: {
                type: "array",
                items: { type: "string", },
                description: "Spawn argv for the ACP server (stdio NDJSON)",
              },
              strategy: {
                type: "string",
                enum: ["failover",],
                description: "Multi-profile strategy (only failover implemented)",
              },
              tiers: {
                type: "object",
                description: "Tier → concrete model mapping",
                properties: {
                  good: { type: "object", description: "Strong tier (planning/design/review)", },
                  fast: { type: "object", description: "Cheap tier (mechanical work)", },
                },
              },
              limits: {
                type: "object",
                description: "loop-lore-side usage caps (optional; missing = unlimited)",
                properties: {
                  rpm: { type: "integer", description: "Max dispatches per rolling 60s", },
                  tokensPerDay: { type: "integer", description: "Max tokens per rolling 24h", },
                },
              },
              tosGrayzoneAcknowledged: {
                type: "boolean",
                default: false,
                description:
                  "Explicit acknowledgement that harness-as-provider use of this profile for RPG/other non-chat functionalities may conflict with the provider's ToS when the profile is subscription-backed. Local execution and direct API access are unaffected. Absent/false: the profile keeps flowing exactly as today (this flag records consent only; runtime gating lives in the dispatch guard)",
              },
              generationProvider: {
                type: "string",
                description:
                  "Generation provider instance name (a config.generation.providers key) this profile's turns debit in the shared token ledger. Join key for the shared token ledger debit only. Absent = no shared-ledger debit",
              },
              authMode: {
                type: "string",
                enum: [...HARNESS_AUTH_MODES,],
                description:
                  "Proven auth mode for ToS restriction resolution: api-key/byok prove unrestricted API entitlement for non-programming surfaces; subscription modes stay coding-plan-restricted. Absent = unproven (subscription-capable flavors fail closed to restricted)",
              },
              health: {
                type: "object",
                description: "Circuit-breaker thresholds (optional)",
                properties: {
                  maxConsecutiveFailures: { type: "integer", description: "Failures before the breaker opens", },
                  cooldownMs: { type: "integer", description: "Open-breaker cooldown in ms", },
                },
              },
              sandboxRoot: {
                type: "string",
                description:
                  "Mandatory existing directory for fs-capable profiles: permission scope, child cwd and fs-bridge root. No process.cwd() fallback",
              },
              fs: {
                type: "boolean",
                default: true,
                description:
                  "Whether the profile uses the fs bridges (default true). Set false for a profile that needs no filesystem: no sandboxRoot is required and no fs capability is advertised",
              },
              bwrapPath: {
                type: "string",
                description:
                  "Absolute path to an executable bubblewrap binary used by loop-lore's wrapper to confine this profile's child. Optional; when configured but unavailable the spawn fails closed",
              },
              protocolVersion: {
                type: "number",
                description:
                  "ACP protocol version to request at initialize (default 1; 2 negotiates v2 when the agent supports it)",
              },
              mcpServers: {
                type: "array",
                description:
                  "MCP servers handed to the harness agent via session/new (stdio name/command/args/env, verbatim)",
                items: { type: "object", },
              },
              additionalDirectories: {
                type: "array",
                items: { type: "string", },
                description:
                  "Extra absolute workspace roots handed to the agent via session/new (relative entries are rejected)",
              },
              mode: {
                type: "string",
                description:
                  "Default mode id for session/set_mode (e.g. plan/act); absent = only explicitly passed ids are sent",
              },
            },
          },
        },
      },
    },
    repoAccess: {
      type: "object",
      description:
        "RSI repo-root access tier (DANGEROUS, default off): lets the server-resolved internal-service principal execute repo commands and touch repo-root paths (src/, .plan/, migrations, workflows). Every decision is audited to tool_call_audit; the gate fails closed",
      properties: {
        enabled: {
          type: "boolean",
          default: false,
          description:
            "Master switch for the repo-access tier. False (default) denies every repo-access execution regardless of principal or grants; only the operator may enable it",
        },
      },
    },
    transcripts: {
      type: "object",
      description:
        "External harness transcript/log/session import (default off, admin-gated, read-only preview/import).",
      properties: {
        enabled: { type: "boolean", default: false, description: "Master switch (default off).", },
        maxBytes: { type: "integer", default: 1048576, description: "Per-file max bytes (hard ceiling 16 MiB).", },
        maxTurns: { type: "integer", default: 200, description: "Max normalized turns kept per session.", },
        redaction: {
          type: "object",
          description: "Strict redaction policy.",
          properties: {
            mode: { type: "string", enum: ["strict",], default: "strict", },
            redactSecrets: { type: "boolean", default: true, },
            redactAbsoluteHomePaths: { type: "boolean", default: true, },
          },
        },
        sources: {
          type: "array",
          description: "Allowlisted external transcript sources with absolute roots.",
          items: {
            type: "object",
            properties: {
              kind: { type: "string", description: "Source kind allowlist.", },
              enabled: { type: "boolean", default: false, },
              roots: { type: "array", items: { type: "string", }, description: "Absolute, realpath-confined roots.", },
            },
          },
        },
      },
    },
    queue: {
      type: "object",
      description:
        "Local harness turn queue admission and bounded rate-limit retry. Defaults preserve queue concurrency (2) and only change behavior for classified rate-limit failures.",
      properties: {
        maxConcurrent: {
          type: "integer",
          default: 2,
          description: "Max running harness turns this process may claim globally (per-profile remains serialized).",
        },
        rateLimit: {
          type: "object",
          description:
            "Bounded adaptive retry for rate-limit-class failures only (priority>0 urgent, ==0 normal, <0 background).",
          properties: {
            urgent: { type: "object", description: "Retry budget for priority>0 turns.", },
            normal: { type: "object", description: "Retry budget for priority==0 turns.", },
            background: { type: "object", description: "Retry budget for priority<0 turns.", },
          },
        },
      },
    },
  },
  required: ["acp",] as const,
};
