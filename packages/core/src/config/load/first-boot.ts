// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 484
// src/config/load/first-boot.ts — First-boot PII secret promotion
//
// Fresh clone plus plain `bun run start` with no env vars fails at
// validatePiiSafety: unset NODE_ENV counts as production-like, so the three
// PII secrets throw before any dev fallback can apply. This module closes
// that gate on the promoted-random-secret path: when no config file exists
// anywhere and at least one PII secret is unresolvable, generate >= 32-char
// secrets, persist them to gitignored `config.local.yaml` (chmod 0600), and
// merge them into the in-memory config so the same boot validates.
//
// Write-once: a real pre-existing config file skips promotion entirely (the
// operator owns that config; validatePiiSafety then throws its documented
// error). A zero-byte/unparsable config.local.yaml is a crash stub, treated
// as absent. Concurrent first boots serialize on an exactly-one-wins claim:
// the winner atomically publishes config.local.yaml while the loser discards
// its own generated values, adopts the winner's via bounded re-read, and
// boots as a non-generating follower (FirstBootContentionError after the
// retry budget, mapped to exit 75 for supervised restart).
// A failed promotion never blocks boot with a half-state: without a file to
// write to, behavior is exactly today's throw.

import fs from "node:fs";
import path from "node:path";
import { getLogger, } from "../../logger";
import { findMainRepoRoot, } from "../../utils/git-worktree";
import type { Config, } from "../schema";
import { resolveInstanceDir, type ServerBind, type StateEnv, } from "../state-dir";
import {
  DEFAULT_CONFIG_FILES,
  DOMAIN_CONFIG_EXTENSIONS,
  DOMAINS,
  LOCAL_CONFIG_FILES,
} from "./constants";
import { migrateLegacyFirstBootFile, } from "./first-boot-migrate";
import { findConfigFile, } from "./fs";
import { deepMerge, } from "./parse";
import {
  isDevEnv,
  resolveNsfwPiiSecret,
  resolveReporterHashSecret,
  resolveTelemetryPiiSecret,
} from "./pii-safety";

/** Gitignored per-developer file the generated secrets are promoted into. */
export const FIRST_BOOT_FILE = "config.local.yaml";

/**
 * Resolve the state dir that owns this instance's promotion file. Passing the
 * loaded server bind keeps the slug identical to the DB's at boot time.
 * @param server - loaded server bind (host + port are enough)
 * @param env - environment to read (defaults to process.env)
 * @returns the per-instance state dir
 * @throws When the slug is unstable (ephemeral port with no instance name)
 */
export function resolveFirstBootInstanceDir(
  server: ServerBind,
  env: StateEnv = process.env,
): string {
  return resolveInstanceDir(env, server,);
}

/** Random bytes per generated secret: 48 bytes -> 64 base64 chars. */
export const GENERATED_SECRET_BYTES = 48;

/** Age after which a zero-byte promotion claim is treated as abandoned. */
export const FIRST_BOOT_STALE_CLAIM_MS = 5_000;

/**
 * Thrown when a first-boot loser cannot adopt the winner's file: the claim
 * was lost and bounded re-read never produced a readable complete file.
 * The message names the file and the backoff spent; src/server/index.ts maps
 * it to FIRST_BOOT_RETRY_EXIT so a supervisor restarts the loser.
 */
export class FirstBootContentionError extends Error {
  readonly directory: string;
  readonly attempts: number;
  readonly intervalMs: number;
  constructor(directory: string, attempts: number, intervalMs: number,) {
    super(
      `first boot: winner's ${FIRST_BOOT_FILE} in ${directory} never became readable after retry (${attempts}x${intervalMs}ms); re-run to adopt it`,
    );
    this.name = "FirstBootContentionError";
    this.directory = directory;
    this.attempts = attempts;
    this.intervalMs = intervalMs;
  }
}

/** Loser re-read attempts before giving up on the winner's file. */
export const FIRST_BOOT_READ_ATTEMPTS = 20;

/** Pause between loser re-reads (attempts x interval ~= 2s total budget). */
export const FIRST_BOOT_READ_INTERVAL_MS = 100;

/**
 * First-boot promotion outcome for the boot summary line (S4).
 *
 * - `created`: this boot generated fresh secrets into the promotion file.
 * - `existed-adopted`: a concurrent boot won the publish race; this boot
 *   discarded its own secrets and adopted the winner's file as-is.
 * - `existed-restart`: the promotion file already exists and the merged
 *   config resolves every secret — a post-first-boot (service restart) boot.
 * - `skipped-dev`: dev environment, promotion never runs.
 * - `skipped-operator-config`: the operator provided the config (a config
 *   file exists, or every secret resolves from env), so there is nothing to
 *   promote; validatePiiSafety still throws on missing secrets.
 */
export type FirstBootPromotion =
  | "created"
  | "existed-adopted"
  | "existed-restart"
  | "skipped-dev"
  | "skipped-operator-config";

/** Outcome of the most recent promotion run in this process. */
let lastFirstBootPromotion: FirstBootPromotion | undefined;

/**
 * Outcome of the most recent promotion run in this process, for the boot
 * readiness summary line. `undefined` when promotion has not run yet.
 * @returns The last promotion outcome, if any.
 */
export function getLastFirstBootPromotion(): FirstBootPromotion | undefined {
  return lastFirstBootPromotion;
}

/** Secrets generated by one promotion run; only missing ones are set. */
export interface FirstBootSecrets {
  nsfwPiiSecret?: string;
  reporterHashSecret?: string;
  telemetryPiiSecret?: string;
}

/**
 * Generate one PII secret: 48 CSPRNG bytes, base64 (64 chars, all safe
 * inside a double-quoted YAML scalar).
 * @returns The generated secret.
 */
export function generatePiiSecret(): string {
  return crypto.getRandomValues(new Uint8Array(GENERATED_SECRET_BYTES,),).toBase64();
}

/**
 * A zero-byte or unparsable promotion file is a crash stub, not an operator
 * config: the winner O_EXCL-claims FIRST_BOOT_FILE before its atomic rename,
 * and a crash in that gap leaves an empty file that would otherwise convince
 * the admission check an operator owns the config, permanently bricking the
 * exit-75 retry. Other local config files are always operator-owned.
 * @param directory - Project root used to identify the promotion file.
 * @param file - Candidate local config path.
 * @returns True when the file counts as an operator-owned config.
 */
// TODO(env): bun-only — Bun.YAML validates the promotion file; route through the shared parser when a node target lands.
function isUsableLocalConfig(directory: string, file: string,): boolean {
  if (file !== path.join(directory, FIRST_BOOT_FILE,)) { return true; }
  try {
    const content = fs.readFileSync(file, "utf8",);
    if (content.length === 0) { return false; }
    Bun.YAML.parse(content,);
    return true;
  } catch {
    return false;
  }
}

/**
 * True when any user-editable config file exists (main, local, default,
 * domain, or env candidates — same search roots as loadConfig).
 * @param directory - Project root to probe.
 * @returns True when at least one config file exists.
 */
export function hasAnyConfigFile(directory: string,): boolean {
  const local = findConfigFile(directory, LOCAL_CONFIG_FILES,);
  if (local && isUsableLocalConfig(directory, local.path,)) {
    return true;
  }
  if (findConfigFile(directory,) ?? findConfigFile(directory, DEFAULT_CONFIG_FILES,)) {
    return true;
  }

  const mainRoot = findMainRepoRoot(directory,);
  const candidates = [
    path.join(directory, "env.yaml",),
    path.join(directory, "configs", "env.yaml",),
    path.join(directory, "env.toml",),
    path.join(directory, "configs", "env.toml",),
  ];
  if (mainRoot && mainRoot !== directory) {
    candidates.push(
      path.join(mainRoot, "env.yaml",),
      path.join(mainRoot, "configs", "env.yaml",),
      path.join(mainRoot, "env.toml",),
      path.join(mainRoot, "configs", "env.toml",),
    );
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate,)) { return true; }
  }

  for (const domain of DOMAINS) {
    const names = DOMAIN_CONFIG_EXTENSIONS.map((ext,) => `config.${domain}${ext}`);
    if (findConfigFile(directory, names,)) { return true; }
  }

  return false;
}

/**
 * Render the promotion file: header comment plus only the generated
 * sections, so env- or file-provided values are never echoed back.
 * @param secrets - Generated secrets (missing members are omitted).
 * @returns YAML document text.
 */
export function renderFirstBootYaml(secrets: FirstBootSecrets,): string {
  const lines = [
    "# Loop Lore first-boot secrets - generated automatically on first boot.",
    "# This file is gitignored and chmod 0600. Edit values freely; deleting it",
    "# restores fresh-clone behavior (secrets regenerate on next boot).",
  ];
  if (secrets.nsfwPiiSecret !== undefined || secrets.reporterHashSecret !== undefined) {
    lines.push("nsfw:",);
    if (secrets.nsfwPiiSecret !== undefined) { lines.push(`  piiSecret: "${secrets.nsfwPiiSecret}"`,); }
    if (secrets.reporterHashSecret !== undefined) {
      lines.push(`  reporterHashSecret: "${secrets.reporterHashSecret}"`,);
    }
  }
  if (secrets.telemetryPiiSecret !== undefined) {
    lines.push("observability:", "  telemetry:", `    piiSecret: "${secrets.telemetryPiiSecret}"`,);
  }
  return `${lines.join("\n",)}\n`;
}

/**
 * Refuse a final-component symlink at the promotion path: an attacker who
 * plants config.local.yaml as a symlink would otherwise choose where the
 * winner writes (and what the loser reads). Missing file: nothing to refuse.
 * @param target - Resolved promotion file path.
 * @param phase - "publish" or "read", for the loud error message.
 */
function assertPromotionPathNotSymlink(target: string, phase: "publish" | "read",): void {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(target,);
  } catch {
    return;
  }
  if (stat.isSymbolicLink()) {
    throw new Error(
      `first boot: refusing to ${phase} ${FIRST_BOOT_FILE} through a symlink at ${target}; remove the link so promotion can write a real file`,
    );
  }
}

/**
 * Unlink an abandoned zero-byte claim stub so O_EXCL can be re-attempted.
 * Fresh claims (another live boot mid-publish) and any non-empty file —
 * including a real operator config — are left untouched.
 * @param target - Promotion file path (already symlink-checked by caller).
 */
function reclaimStaleClaim(target: string,): void {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(target,);
  } catch {
    return;
  }
  if (stat.isSymbolicLink() || stat.size !== 0) { return; }
  if (Date.now() - stat.mtimeMs <= FIRST_BOOT_STALE_CLAIM_MS) { return; }
  // ponytail: lstat/unlink is racy, but only a stub older than the threshold
  // (so no live publisher owns it) qualifies; add a dev/ino guard if a
  // suspended publisher ever proves realistic.
  fs.unlinkSync(target,);
}

/**
 * Persist the promotion file with exactly-one-wins semantics across
 * concurrent first boots, and chmod 0600.
 * @param directory - Project root receiving the file.
 * @param secrets - Generated secrets to persist.
 * @returns "created" for the winner, "existed" when another boot won the race.
 * @throws If the target or predictable temp path is a symlink, or the temp
 * path already exists, so a planted path can never redirect the secret.
 */
export function writeFirstBootFile(directory: string, secrets: FirstBootSecrets,): "created" | "existed" {
  const target = path.join(directory, FIRST_BOOT_FILE,);
  // The instance state dir may not exist yet at first boot.
  fs.mkdirSync(directory, { recursive: true, mode: 0o700, },);
  // NOTE: the tmp-write plus atomic rename below is a local-filesystem
  // guarantee; first boot on NFS or any other shared volume is out of scope
  // (single-host only).
  assertPromotionPathNotSymlink(target, "publish",);
  reclaimStaleClaim(target,);
  const tmp = `${target}.${process.pid}.tmp`;
  const content = Buffer.from(renderFirstBootYaml(secrets,), "utf8",);
  // O_EXCL fails closed when a symlink or leftover path already sits here,
  // instead of following it and redirecting the secret to an attacker's file.
  const tmpFd = fs.openSync(tmp, "wx", 0o600,);
  try {
    fs.writeSync(tmpFd, content,);
    fs.fsyncSync(tmpFd,);
  } finally {
    fs.closeSync(tmpFd,);
  }
  fs.chmodSync(tmp, 0o600,);
  // Claim the target itself with O_EXCL, then atomically rename the complete
  // tmp over the zero-byte claim. A loser either fails the claim (EEXIST) or
  // observes the claim stub and retries until this rename lands; it never
  // sees a torn secret file. Winner/loser outcome is byte-identical to the
  // old direct-O_EXCL write — only the visibility changes.
  let claim: number;
  try {
    claim = fs.openSync(target, "wx", 0o600,);
  } catch (error) {
    try {
      fs.unlinkSync(tmp,);
    } catch {
      /* already gone */
    }
    if (error instanceof Error && "code" in error && error.code === "EEXIST") { return "existed"; }
    throw error;
  }
  fs.closeSync(claim,);
  fs.renameSync(tmp, target,);
  fs.chmodSync(target, 0o600,);
  return "created";
}

/**
 * True when the resolver throws (secret unresolvable in this environment).
 * Short-but-present secrets are NOT missing: overwriting an operator value
 * is never promotion's job.
 * @param resolver - One of the resolve*PiiSecret functions, bound.
 * @returns True when the secret must be generated.
 */
function isMissingSecret(resolver: () => string,): boolean {
  try {
    resolver();
    return false;
  } catch {
    return true;
  }
}

/**
 * Build the deep-merge patch for a generated/adopted secret subset.
 * @param secrets - Secrets to merge (missing members are omitted).
 * @returns Patch shaped like the config's nsfw/observability branches.
 */
function firstBootPatch(secrets: FirstBootSecrets,): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  const nsfw: Record<string, string> = {};
  if (secrets.nsfwPiiSecret !== undefined) { nsfw["piiSecret"] = secrets.nsfwPiiSecret; }
  if (secrets.reporterHashSecret !== undefined) { nsfw["reporterHashSecret"] = secrets.reporterHashSecret; }
  if (Object.keys(nsfw,).length > 0) { patch["nsfw"] = nsfw; }
  if (secrets.telemetryPiiSecret !== undefined) {
    patch["observability"] = { telemetry: { piiSecret: secrets.telemetryPiiSecret, }, };
  }
  return patch;
}

/**
 * Extract the secret subset from a parsed promotion file. Throws on any
 * shape that is not a complete-enough winner file (empty claim stub, torn
 * YAML already rejected by the parser, non-string values): every such case
 * is transient under atomic publish, so the caller retries within budget.
 * @param parsed - Bun.YAML.parse output for the winner's file.
 * @param target - File path, for error messages.
 * @returns The secrets present in the file (possibly empty for the claim stub).
 */
function extractWinnerSecrets(parsed: unknown, target: string,): FirstBootSecrets {
  if (parsed === null || typeof parsed !== "object") {
    throw new Error(`first boot: ${target} parsed to empty; retrying the winner's publish`,);
  }
  const root = parsed as Record<string, unknown>;
  const secrets: FirstBootSecrets = {};
  const take = (holder: unknown, key: string,): string | undefined => {
    if (holder === null || typeof holder !== "object") { return undefined; }
    const value = (holder as Record<string, unknown>)[key];
    if (value === undefined) { return undefined; }
    if (typeof value !== "string" || value.length === 0) {
      throw new Error(`first boot: ${target} holds a non-string secret; retrying the winner's publish`,);
    }
    return value;
  };
  const nsfwHolder = root["nsfw"];
  const pii = take(nsfwHolder, "piiSecret",);
  if (pii !== undefined) { secrets.nsfwPiiSecret = pii; }
  const reporter = take(nsfwHolder, "reporterHashSecret",);
  if (reporter !== undefined) { secrets.reporterHashSecret = reporter; }
  const telemetryHolder = root["observability"];
  const telemetry = telemetryHolder !== null && typeof telemetryHolder === "object"
    ? (telemetryHolder as Record<string, unknown>)["telemetry"]
    : undefined;
  const telemetryPii = take(telemetry, "piiSecret",);
  if (telemetryPii !== undefined) { secrets.telemetryPiiSecret = telemetryPii; }
  return secrets;
}

/**
 * Bounded re-read of the winner's promotion file for a boot that lost the
 * publish claim. Parse failures (claim stub visible before the rename,
 * slow-writer tear) retry until the budget is spent; symlink and
 * group/other-readable files fail fast with a loud error.
 * @param directory - Project root holding the promotion file.
 * @param attempts - Re-read attempts before giving up.
 * @param intervalMs - Pause between attempts.
 * @returns The winner's secrets (at least one present).
 */
export function readWinnerFirstBootSecrets(
  directory: string,
  attempts: number = FIRST_BOOT_READ_ATTEMPTS,
  intervalMs: number = FIRST_BOOT_READ_INTERVAL_MS,
): FirstBootSecrets {
  const target = path.join(directory, FIRST_BOOT_FILE,);
  // NOTE: the winner's rename is atomic only on a local filesystem; like the
  // publish side, waiting on it from NFS or another shared volume is out of
  // scope (single-host only).
  const log = getLogger().child({ module: "config", },);
  let lastSize = -1;
  let lastMtimeMs = -1;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4,),), 0, 0, intervalMs,);
    }
    try {
      fs.statSync(target,);
    } catch {
      continue;
    }
    assertPromotionPathNotSymlink(target, "read",);
    const mode = fs.statSync(target,).mode & 0o777;
    if ((mode & 0o077) !== 0) {
      throw new Error(
        `first boot: refusing to trust ${target} readable by group/other (mode 0o${
          mode.toString(8,)
        }); chmod 0600 or delete it so secrets regenerate`,
      );
    }
    try {
      const secrets = extractWinnerSecrets(Bun.YAML.parse(fs.readFileSync(target, "utf8",),), target,);
      if (Object.keys(secrets,).length > 0) { return secrets; }
    } catch {
      /* torn or claim-stub content: check growth below, retry within budget */
    }
    // On YAML parse failure check size/mtime stability: retry while the file
    // is still growing (slow writer) and equally while it is stable (the
    // winner's rename may simply not have landed yet); fail after the budget.
    try {
      const now = fs.statSync(target,);
      if (now.size !== lastSize || now.mtimeMs !== lastMtimeMs) {
        log.debug(
          `first boot: ${FIRST_BOOT_FILE} changed under retry (${String(lastSize,)} -> ${
            String(now.size,)
          } bytes); waiting for the winner's publish`,
        );
        lastSize = now.size;
        lastMtimeMs = now.mtimeMs;
      }
    } catch {
      /* vanished mid-read; retry */
    }
  }
  throw new FirstBootContentionError(directory, attempts, intervalMs,);
}

/**
 * Publish-or-adopt for one promotion run: the winner merges its own
 * generated values, the loser discards its own and merges the winner's.
 * Only keys this boot generated are adopted, so env- or file-provided
 * values the winner never generated are never clobbered. Same behavior as
 * {@link publishOrAdoptFirstBootSecrets}, with the winner/loser branch also
 * returned for the boot summary line.
 * @param directory - Project root (loadConfig's cwd).
 * @param config - Merged config (file layers plus env overrides applied).
 * @param generated - Secrets this boot generated for its missing subset.
 * @returns The config with winner secrets merged in, plus the outcome.
 */
export function publishOrAdoptFirstBootSecretsWithOutcome(
  directory: string,
  config: Config,
  generated: FirstBootSecrets,
): { config: Config; promotion: Extract<FirstBootPromotion, "created" | "existed-adopted"> } {
  const log = getLogger().child({ module: "config", },);
  const outcome = writeFirstBootFile(directory, generated,);
  if (outcome === "created") {
    log.info(
      `first boot: generated PII secrets in ${FIRST_BOOT_FILE} (chmod 0600); GET /api/v1/setup/state reports remaining setup`,
    );
    return { config: deepMerge(config, firstBootPatch(generated,),), promotion: "created", };
  }
  log.info(
    `first boot: ${FIRST_BOOT_FILE} already exists (concurrent boot won); discarding this boot's secrets and adopting the winner's`,
  );
  const winner = readWinnerFirstBootSecrets(directory,);
  const adopted: FirstBootSecrets = {};
  if (generated.nsfwPiiSecret !== undefined && winner.nsfwPiiSecret !== undefined) {
    adopted.nsfwPiiSecret = winner.nsfwPiiSecret;
  }
  if (generated.reporterHashSecret !== undefined && winner.reporterHashSecret !== undefined) {
    adopted.reporterHashSecret = winner.reporterHashSecret;
  }
  if (generated.telemetryPiiSecret !== undefined && winner.telemetryPiiSecret !== undefined) {
    adopted.telemetryPiiSecret = winner.telemetryPiiSecret;
  }
  return { config: deepMerge(config, firstBootPatch(adopted,),), promotion: "existed-adopted", };
}

/**
 * Publish-or-adopt for one promotion run: the winner merges its own
 * generated values, the loser discards its own and merges the winner's.
 * Only keys this boot generated are adopted, so env- or file-provided
 * values the winner never generated are never clobbered.
 * @param directory - Project root (loadConfig's cwd).
 * @param config - Merged config (file layers plus env overrides applied).
 * @param generated - Secrets this boot generated for its missing subset.
 * @returns The config with winner secrets merged in.
 */
export function publishOrAdoptFirstBootSecrets(
  directory: string,
  config: Config,
  generated: FirstBootSecrets,
): Config {
  return publishOrAdoptFirstBootSecretsWithOutcome(directory, config, generated,).config;
}

/**
 * First-boot promotion, called from loadConfig after validateAuthSafety and
 * before validatePiiSafety. Dev environments, fully-configured environments,
 * and operator-owned configs pass through untouched. Same behavior as
 * {@link ensureFirstBootPiiSecrets}, with the taken branch also returned for
 * the boot summary line.
 * @param directory - Project root (loadConfig's cwd).
 * @param config - Merged config (file layers plus env overrides applied).
 * @param promotionDirectory - State dir owning the promotion file; defaults to `directory`.
 * @returns The config with generated secrets merged in (or unchanged), plus
 * the promotion outcome.
 */
export function ensureFirstBootPiiSecretsWithOutcome(
  directory: string,
  config: Config,
  promotionDirectory: string = directory,
): { config: Config; promotion: FirstBootPromotion } {
  if (isDevEnv()) {
    lastFirstBootPromotion = "skipped-dev";
    return { config, promotion: "skipped-dev", };
  }

  // The legacy checkout-level file is itself a "config file". Migrate it
  // before the operator-config guard so it cannot suppress per-instance
  // promotion forever.
  if (promotionDirectory !== directory) {
    migrateLegacyFirstBootFile(directory, promotionDirectory, FIRST_BOOT_FILE,);
  }

  const generated: FirstBootSecrets = {};
  if (isMissingSecret(() => resolveNsfwPiiSecret(config.nsfw,))) {
    generated.nsfwPiiSecret = generatePiiSecret();
  }
  if (isMissingSecret(() => resolveReporterHashSecret(config.nsfw,))) {
    generated.reporterHashSecret = generatePiiSecret();
  }
  if (isMissingSecret(() => resolveTelemetryPiiSecret(config.observability?.telemetry,))) {
    generated.telemetryPiiSecret = generatePiiSecret();
  }
  if (Object.keys(generated,).length === 0) {
    // Nothing to promote. When the promotion file already exists this is a
    // post-first-boot (service restart) boot; otherwise every secret came
    // from the operator (env or config file). The branch is classified from
    // the same state this decision used, not from re-checked env flags.
    const promotion: FirstBootPromotion = fs.existsSync(path.join(promotionDirectory, FIRST_BOOT_FILE,),)
      ? "existed-restart"
      : "skipped-operator-config";
    lastFirstBootPromotion = promotion;
    return { config, promotion, };
  }

  // Operator owns a config file: leave it alone; validatePiiSafety throws
  // the documented error naming the env var to set.
  if (hasAnyConfigFile(directory,)) {
    lastFirstBootPromotion = "skipped-operator-config";
    return { config, promotion: "skipped-operator-config", };
  }

  const published = publishOrAdoptFirstBootSecretsWithOutcome(promotionDirectory, config, generated,);
  lastFirstBootPromotion = published.promotion;
  return published;
}

/**
 * First-boot promotion, called from loadConfig after validateAuthSafety and
 * before validatePiiSafety. Dev environments, fully-configured environments,
 * and operator-owned configs pass through untouched.
 * @param directory - Project root (loadConfig's cwd).
 * @param config - Merged config (file layers plus env overrides applied).
 * @param promotionDirectory - State dir owning the promotion file; defaults to `directory`.
 * @returns The config with generated secrets merged in, or unchanged.
 */
export function ensureFirstBootPiiSecrets(
  directory: string,
  config: Config,
  promotionDirectory: string = directory,
): Config {
  return ensureFirstBootPiiSecretsWithOutcome(directory, config, promotionDirectory,).config;
}
