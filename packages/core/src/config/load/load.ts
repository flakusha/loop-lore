// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 280

// src/config/load/load.ts — Config load pipeline

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { findMainRepoRoot, } from "../../utils/git-worktree";
import type { Config, } from "../schema";
import { createConfigSchema, validate, } from "../schema-class";
import type { ServerBind, } from "../state-dir";
import { resolveInstanceSlugOrNull, resolveStateRoot, } from "../state-dir";
import { findExpansionFile, runTemplateExpansion, validateExpansionConfigErrors, } from "../template-expansion";
import { loadTemplateConfig, } from "../templates-loader";
import { DEFAULT_CONFIG_FILES, ENV_MAP, LOCAL_CONFIG_FILES, } from "./constants";
import { warnUnsupportedDbType, } from "./db-warnings";
import { loadDomainConfigs, } from "./domain";
import { applyEnvironmentOverrides, applyProviderEnvVars, liftFlatEnvKeys, } from "./env";
import {
  ensureFirstBootPiiSecrets,
  FIRST_BOOT_FILE,
  hasAnyConfigFile,
  resolveFirstBootInstanceDir,
} from "./first-boot";
import { domainConfigsDir, explicitConfigFile, findConfigFile, firstExisting, } from "./fs";
import { INSTANCE_ENV_FILE, loadInstanceEnvFile, parseInstanceEnvContent, } from "./instance-env";
import { seedInstanceEnvFile, } from "./instance-env-seed";
import { deepMerge, normalizeConfig, parseFileContent, parseFiniteNumber, } from "./parse";
import { validatePiiSafety, } from "./pii-safety";
import { soloModeDisallowedReason, validateAuthSafety, validateDatabaseSafety, } from "./safety";
import { backupStateBeforeSlugChange, } from "./state-backup-trigger";
import { applyConfigUpgrade, upgradePromotedConfig, } from "./upgrade-config";

import { defaultAuthRequired, } from "../run-mode";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 280
// src/config/load/load.ts — Config load pipeline

/**
 * @param config
 * @returns void
 */
export function validateConfig(config: Config,): void {
  validate(config,);
}

/** Read-only options for {@link loadConfig}. */
export interface LoadConfigOptions {
  /** Skip first-boot secret promotion and promotion-file upgrades. Default false. */
  skipFirstBootPromotion?: boolean;
  /**
   * Skip per-instance env seeding + loading (steps 4.5 / 5.5). Default: skipped
   * automatically under a test runner (NODE_ENV=test, which bun sets) — seeding
   * exports generated AUTH_* secrets into `process.env`, state that leaks
   * across test files in one process and flaky-fies env assertions.
   */
  skipInstanceEnv?: boolean;
}

/**
 * Server bind as `applyEnvironmentOverrides` will leave it: PORT/HOST win over
 * the loaded config file. Every slug consumer in this module must resolve the
 * same instance dir the runtime does, including the seeding/backup calls that
 * run before the overrides are applied.
 * @param server - server bind loaded so far
 * @param env - environment to read
 * @returns the effective bind
 * @throws {Error} when PORT is not a non-negative finite number
 */
function effectiveServerBind(server: Config["server"], env: NodeJS.ProcessEnv = process.env,): ServerBind {
  const host = env.HOST ?? server.host;
  if (env.PORT === undefined) { return { host, port: server.port, }; }
  const port = parseFiniteNumber(env.PORT, Number.NaN, 0,);
  if (Number.isNaN(port,)) {
    // Same contract as applyEnvironmentOverrides, but before any state write.
    throw new Error(
      `Environment variable PORT must be a non-negative finite number, got ${JSON.stringify(env.PORT,)}`,
    );
  }
  return { host, port, };
}

/**
 * Step 4.5: auto-seed the per-instance env file before env-var overrides. A
 * no-op under a test runner ({@link LoadConfigOptions.skipInstanceEnv}): the
 * seeding exports generated AUTH_* secrets into `process.env`, state that
 * leaks across test files in one bun process.
 * @param config - config loaded so far (pre-override auth/encryption values)
 * @param options - read-only callers can suppress promotion writes
 * @param skipInstanceEnv - resolved skip flag (options or test-runner default)
 * @returns void
 */
function seedInstanceEnv(config: Config, options: LoadConfigOptions, skipInstanceEnv: boolean,): void {
  if (options.skipFirstBootPromotion || skipInstanceEnv) { return; }

  // Effective bind (PORT/HOST included) so the seeded/backed-up instance dir
  // is the one loadInstanceEnvFile and the runtime resolve below.
  const effectiveBind = effectiveServerBind(config.server,);
  backupStateBeforeSlugChange(process.env, effectiveBind,);
  seedInstanceEnvFile(process.env, effectiveBind, {
    auth: {
      required: config.auth?.required,
      jwtSecret: config.auth?.jwtSecret,
      csrfSecret: config.auth?.csrfSecret,
      adminUsername: config.auth?.adminUsername,
      adminPassword: config.auth?.adminPassword,
    },
    encryption: {
      required: config.encryption?.required,
      serverEncryptionKey: config.encryption?.serverEncryptionKey,
    },
  }, {
    skipFirstBootPromotion: false,
  },);
}

/** Write the first-boot project config marker (auth.required=true, no secrets).
 *  Deferred until after PII promotion so legacy migration cannot move it. */
function writeFirstBootAuthConfig(
  directory: string,
  env: NodeJS.ProcessEnv,
  server: ServerBind,
): void {
  if (hasAnyConfigFile(directory,)) { return; }
  const target = path.join(directory, FIRST_BOOT_FILE,);
  const slug = resolveInstanceSlugOrNull(env, server,);
  const instanceEnvPath = slug === null
    ? undefined
    : path.join(resolveStateRoot(env,), slug, INSTANCE_ENV_FILE,);
  const content = [
    "# Auto-created by loop-lore first boot (no config found; non-dev requires auth).",
    "# Safe default: auth.required=true (solo/demo is dev-only).",
    "# Admin/JWT secrets are stored in the per-instance env file (0600), not here.",
    "# For local passwordless dev instead: run `bun dev` (LOOP_LORE_RUN_MODE=dev) with AUTH_REQUIRED unset.",
    "auth:",
    "  required: true",
    "",
  ].join("\n",);
  const tmp = `${target}.tmp.${process.pid}.${crypto.randomBytes(6,).toString("hex",)}`;
  let created = false;
  try {
    try {
      fs.writeFileSync(tmp, content, { mode: 0o600, },);
      try {
        fs.chmodSync(tmp, 0o600,);
      } catch { /* best effort */ }
      try {
        fs.linkSync(tmp, target,);
        created = true;
      } catch (error) {
        if ((error as { code?: string }).code !== "EEXIST") { throw error; }
      }
    } finally {
      try {
        fs.unlinkSync(tmp,);
      } catch { /* temp cleanup */ }
    }
  } catch (error) {
    console.warn(
      `loop-lore: could not write first-boot auth config at ${target}: ${
        (error as Error).message
      }; continuing with in-memory auth.required=true`,
    );
    return;
  }
  if (!created) { return; }
  const envMsg = instanceEnvPath ? `; per-instance env secrets: ${instanceEnvPath}` : "";
  console.warn(
    `loop-lore: first boot (no config, non-dev) — created ${target} with auth.required=true${envMsg} (no secret values printed)`,
  );
}

/** Value of AUTH_REQUIRED from the per-instance env file, or undefined when absent (loaded at step 5.5). */
function instanceEnvAuthRequired(server: Config["server"],): string | undefined {
  const slug = resolveInstanceSlugOrNull(process.env, effectiveServerBind(server,),);
  if (slug === null) { return undefined; }
  try {
    const filePath = path.join(resolveStateRoot(process.env,), slug, INSTANCE_ENV_FILE,);
    return parseInstanceEnvContent(fs.readFileSync(filePath, "utf8",),)
      .find((entry,) => entry.key === "AUTH_REQUIRED")?.value;
  } catch {
    return undefined;
  }
}

/**
 * @param cwd - project root to search for config files
 * @param options - read-only callers can suppress promotion writes
 * @returns void
 * @throws {Error} If any config file (default/main/local/env) fails to parse or validation fails.
 */
export function loadConfig(cwd?: string, options: LoadConfigOptions = {},): Config {
  const directory = cwd ?? process.cwd();
  const skipInstanceEnv = options.skipInstanceEnv ?? process.env.NODE_ENV === "test";
  const mainRoot = findMainRepoRoot(directory,);
  const explicit = explicitConfigFile(directory,);
  let config: Config = structuredClone(createConfigSchema().defaults,);
  // Environment-aware default: solo/demo is dev-run-mode only, while a
  // production start defaults to auth-required (multi-user). Config files,
  // AUTH_REQUIRED, and domain/env layers merge on top, so explicit values win.
  config.auth.required = defaultAuthRequired();

  // 1. Load config.default.* if present — team-shared defaults (committed to git)
  //    Priority: .yaml > .yml > .toml (first found wins)
  const defaultFound = findConfigFile(directory, DEFAULT_CONFIG_FILES,);
  if (defaultFound) {
    try {
      const content = fs.readFileSync(defaultFound.path, "utf8",);
      const parsed = parseFileContent(content, defaultFound.ext,);
      config = deepMerge(config, parsed,);
    } catch (error) {
      throw new Error(`Failed to parse config file ${defaultFound.path}: ${(error as Error).message}`, {
        cause: error,
      },);
    }
  }

  // 2. Load main config file (config.yaml / config.yml / config.toml)
  //    Priority: .yaml > .yml > .toml (first found wins)
  const mainFound = explicit ?? findConfigFile(directory,);
  if (mainFound) {
    try {
      const content = fs.readFileSync(mainFound.path, "utf8",);
      const parsed = parseFileContent(content, mainFound.ext,);
      config = deepMerge(config, parsed,);
    } catch (error) {
      throw new Error(`Failed to parse config file ${mainFound.path}: ${(error as Error).message}`, {
        cause: error,
      },);
    }
  }

  // 2.5. Load domain-specific config files (config.<domain>.yaml/yml/toml)
  //      These override the main config per domain.
  config = loadDomainConfigs(
    directory,
    config,
    explicit ? domainConfigsDir(directory, explicit.path,) : undefined,
    mainRoot ?? undefined,
  );

  // 3. Load config.local.* if present — per-developer overrides (gitignored)
  //    Priority: .yaml > .yml > .toml (first found wins)
  const localFound = findConfigFile(directory, LOCAL_CONFIG_FILES,);
  if (localFound) {
    try {
      const content = fs.readFileSync(localFound.path, "utf8",);
      const parsed = parseFileContent(content, localFound.ext,);
      config = deepMerge(config, parsed,);
    } catch (error) {
      throw new Error(`Failed to parse config file ${localFound.path}: ${(error as Error).message}`, {
        cause: error,
      },);
    }
  }

  // 4. Load env config if present — overrides config file values
  //    YAML takes priority over TOML (if both exist, YAML wins).
  //    Also check main repo root when running in a worktree.
  const envConfigCandidates = [
    path.join(directory, "env.yaml",),
    path.join(directory, "configs", "env.yaml",),
    path.join(directory, "env.toml",),
    path.join(directory, "configs", "env.toml",),
  ];

  if (mainRoot && mainRoot !== directory) {
    envConfigCandidates.push(
      path.join(mainRoot, "env.yaml",),
      path.join(mainRoot, "configs", "env.yaml",),
      path.join(mainRoot, "env.toml",),
      path.join(mainRoot, "configs", "env.toml",),
    );
  }

  const envConfigPath = firstExisting(envConfigCandidates,);
  // A flat AUTH_REQUIRED key in the env file is the same operator auth-mode
  // override as the process env var; liftFlatEnvKeys() consumes the key, so
  // record its presence before the merge.
  let authRequiredFromEnvFile = false;
  if (envConfigPath) {
    const ext = envConfigPath.split(".",).pop() as string;
    try {
      const content = fs.readFileSync(envConfigPath, "utf8",);
      const parsed = parseFileContent(content, ext,);
      authRequiredFromEnvFile = typeof parsed === "object" && parsed !== null && "AUTH_REQUIRED" in parsed;
      // Flat ENV_MAP-style keys (TELEMETRY_PII_SECRET, ...) hoist to their
      // nested config paths; explicit nested keys in the same file win.
      config = deepMerge(
        config,
        normalizeConfig(liftFlatEnvKeys(parsed, ENV_MAP,),),
      );
    } catch (error) {
      throw new Error(`Failed to parse ${envConfigPath}: ${(error as Error).message}`, {
        cause: error,
      },);
    }
  }

  const instanceAuthRequired = skipInstanceEnv ? undefined : instanceEnvAuthRequired(config.server,);
  const authModeEnvExplicitBeforeInstanceEnv = authRequiredFromEnvFile ||
    process.env.AUTH_REQUIRED !== undefined ||
    instanceAuthRequired !== undefined;
  const nonDevRunMode = soloModeDisallowedReason({ authModeEnvExplicit: false, },) !== null;
  const bootstrapFirstBootAuth = !options.skipFirstBootPromotion &&
    !skipInstanceEnv &&
    !authModeEnvExplicitBeforeInstanceEnv &&
    !hasAnyConfigFile(directory,) &&
    soloModeDisallowedReason({ authModeEnvExplicit: authModeEnvExplicitBeforeInstanceEnv, },) !== null;

  // 4.5. Narrow first boot: no config, non-dev, no explicit AUTH_REQUIRED intent,
  // not a probe/test skip. Force auth-required mode in memory (never solo) so
  // seedInstanceEnv() creates admin/JWT secrets; project config.local.yaml is
  // written after PII promotion to avoid migration collisions.
  if (bootstrapFirstBootAuth) {
    config.auth.required = true;
  }

  // An explicit per-instance env AUTH_REQUIRED=true on non-dev enables required
  // auth before secrets are seeded: process.env gets the instance env only at
  // step 5.5, after applyEnvironmentOverrides. Real process env still wins, and
  // dev keeps its solo refusal.
  if (
    nonDevRunMode &&
    process.env.AUTH_REQUIRED === undefined &&
    instanceAuthRequired !== undefined &&
    ["true", "1", "on", "yes",].includes(instanceAuthRequired.trim().toLowerCase(),)
  ) {
    config.auth.required = true;
  }

  // 4.5. Auto-seed per-instance env file before overrides
  seedInstanceEnv(config, options, skipInstanceEnv,);

  // 5. Apply env var overrides — highest priority
  config = applyEnvironmentOverrides(config, ENV_MAP,);
  applyProviderEnvVars(config,);

  // 5.5. Load the per-instance env file (<instanceDir>/env) into process.env
  //      for keys not already set. Runs after config is final so the
  //      instance slug matches the runtime dir; feeds call-time env readers
  //      that bypass config (HONKBOX_API_KEY, HONKBOX_BASE_URL).
  if (!skipInstanceEnv) {
    loadInstanceEnvFile(process.env, { host: config.server.host, port: config.server.port, },);
  }

  // process.env also holds the per-instance env file by now (loaded above), so
  // this covers process env + instance env; the flat env-file key was recorded
  // before liftFlatEnvKeys() consumed it.
  const authModeEnvExplicit = authRequiredFromEnvFile || process.env.AUTH_REQUIRED !== undefined;

  // 6. Load template configs from configs/templates/ directory
  config.templates = loadTemplateConfig(directory,);

  // 6.5. Run template expansion to extend base configs, then reject an
  //     expansion (or base) config whose intent patterns reference
  //     emotions nobody defined. Without this the typo merges silently.
  const expansionResult = runTemplateExpansion(directory, config.templates.avatar,);
  config.templates.avatar = expansionResult.config;
  validateExpansionConfigErrors(config.templates.avatar, findExpansionFile(directory,),);

  // 7. Backward compat: wrap single sd provider object in array
  const sd = config.generation.providers.sd;
  if (sd && !Array.isArray(sd,)) {
    config.generation.providers.sd = [sd,];
  }

  // 7.5. Reject providers with no registry implementation. A configured but
  //      undispatchable provider would otherwise resolve by name (BYO-key
  //      checks, instance listings) and only fail at generation time.
  if (config.generation.providers.bedrock) {
    throw new Error(
      "generation.providers.bedrock is configured, but no Bedrock provider implementation exists — remove the bedrock block from your config",
    );
  }

  // The unsupported-db-type warning fires BEFORE validation: the runtime is
  // always SQLite, so the operator must see that even when a later check
  // aborts the boot.
  warnUnsupportedDbType(config.db?.type,);
  validateConfig(config,);
  validateDatabaseSafety(config,);
  validateAuthSafety(config, { authModeEnvExplicit, },);
  // Read-only callers (token lookup) must not create or rewrite local secrets.
  if (!options.skipFirstBootPromotion) {
    const firstBootDir = resolveFirstBootInstanceDir({ host: config.server.host, port: config.server.port, },);
    config = ensureFirstBootPiiSecrets(directory, config, firstBootDir,);
    const upgraded = upgradePromotedConfig({ directory: firstBootDir, inMemoryConfig: config, },);
    if (upgraded.addedKeys.length > 0) {
      config = applyConfigUpgrade({ config, upgraded, },);
    }

    // Promotion/upgrade merged values in AFTER the validation above; re-check
    // the merged result so a bad promoted value cannot reach the runtime.
    validateConfig(config,);
    validateDatabaseSafety(config,);
    validateAuthSafety(config, { authModeEnvExplicit, },);

    if (bootstrapFirstBootAuth) {
      writeFirstBootAuthConfig(directory, process.env, { host: config.server.host, port: config.server.port, },);
    }
  }

  validatePiiSafety(config,);
  return config;
}
