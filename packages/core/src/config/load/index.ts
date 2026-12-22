// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/load/index.ts — Config loader barrel

export { restore, snapshot, } from "../state-backup";
export { DEFAULT_CONFIG_FILES, ENV_MAP, LOCAL_CONFIG_FILES, } from "./constants";
export { applyProviderEnvVars, } from "./env";
export {
  ensureFirstBootPiiSecrets,
  ensureFirstBootPiiSecretsWithOutcome,
  FIRST_BOOT_FILE,
  FIRST_BOOT_READ_ATTEMPTS,
  FIRST_BOOT_READ_INTERVAL_MS,
  FirstBootContentionError,
  generatePiiSecret,
  getLastFirstBootPromotion,
  hasAnyConfigFile,
  publishOrAdoptFirstBootSecrets,
  publishOrAdoptFirstBootSecretsWithOutcome,
  readWinnerFirstBootSecrets,
  resolveFirstBootInstanceDir,
  writeFirstBootFile,
} from "./first-boot";
export type { FirstBootPromotion, } from "./first-boot";
export {
  extractWinnerSecrets,
  firstBootPatch,
  type FirstBootSecrets,
  renderFirstBootYaml,
} from "./first-boot-content";
export { migrateLegacyFirstBootFile, } from "./first-boot-migrate";
export type { LegacyFirstBootMigration, } from "./first-boot-migrate";
export { domainConfigsDir, explicitConfigFile, } from "./fs";
export { INSTANCE_ENV_FILE, loadInstanceEnvFile, parseInstanceEnvContent, } from "./instance-env";
export { seedInstanceEnvFile, } from "./instance-env-seed";
export type { SeedOptions, } from "./instance-env-seed";
export { loadConfig, validateConfig, } from "./load";
export { coerceValue, deepMerge, setByPath, } from "./parse";
export { MIN_PII_SECRET_LENGTH, validatePiiSafety, } from "./pii-safety";
export {
  isLoopbackHost,
  MIN_JWT_SECRET_LENGTH,
  SESSION_JWT_DIVERGENCE_TOLERANCE_SEC,
  sessionJwtDivergenceWarning,
  soloModeDisallowedReason,
  validateAuthSafety,
  validateDatabaseSafety,
} from "./safety";
export { backupStateBeforeSlugChange, LAST_SLUG_MARKER, } from "./state-backup-trigger";
export {
  applyConfigUpgrade,
  createFsConfigUpgradeWriter,
  PROMOTED_SECRET_PATHS,
  upgradePromotedConfig,
} from "./upgrade-config";
export type { UpgradePromotedConfigResult, } from "./upgrade-config";
export {
  appendMissingYamlKeys,
  CONFIG_KEY_MIGRATIONS,
  fillMissingConfigPaths,
  mergeMissingConfigKeys,
  readConfigPath,
  UPGRADE_COMMENT_MARKER,
} from "./upgrade-merge";
