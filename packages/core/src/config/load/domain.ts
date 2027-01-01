// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/load/domain.ts — Domain-specific config loading & validation

import fs from "node:fs";
import path from "node:path";
import type { Config, } from "../schema";
import { DOMAIN_ALIASES, DOMAIN_CONFIG_EXTENSIONS, DOMAINS, } from "./constants";
import { deepMerge, parseFileContent, } from "./parse";

/**
 * Load domain-specific config files from configs/ directory.
 *
 * Each domain file (config.<domain>.yaml/yml/toml) is loaded and merged
 * into the base config. Domain configs override the main config.
 * @param directory - The directory to search for domain configs
 * @param baseConfig - The base config to merge domain configs into
 * @param configsDir - Explicit domain-config directory (per-instance); when
 *   omitted, `<directory>/configs` is used with the mainRoot fallback below.
 * @param mainRoot - Main checkout root to fall back to when running in a
 *   worktree (ignored when an explicit configsDir is given, so a per-instance
 *   config never leaks the main checkout domain configs)
 * @returns Merged config with domain overrides applied
 * @throws {Error} If a domain config file fails to parse.
 */
export function loadDomainConfigs(
  directory: string,
  baseConfig: Config,
  configsDir?: string,
  mainRoot?: string,
): Config {
  // Worktree dir merges last so its overrides win; the main checkout fills
  // domains that only live there (configs/*.yaml are gitignored user files).
  const dirs = configsDir
    ? [configsDir,]
    : mainRoot && mainRoot !== directory
    ? [path.join(mainRoot, "configs",), path.join(directory, "configs",),]
    : [path.join(directory, "configs",),];

  let config = baseConfig;

  for (const dir of dirs) {
    for (const domain of [...DOMAINS, ...Object.keys(DOMAIN_ALIASES,),]) {
      const canonical = (DOMAIN_ALIASES as Record<string, string>)[domain] ?? domain;
      for (const ext of DOMAIN_CONFIG_EXTENSIONS) {
        const domainFile = `config.${domain}${ext}`;
        const domainPath = path.join(dir, domainFile,);
        if (fs.existsSync(domainPath,)) {
          try {
            const content = fs.readFileSync(domainPath, "utf8",);
            const parsed = parseFileContent(content, ext.slice(1,),);
            validateDomainConfig(canonical, parsed, domainPath,);
            config = deepMerge(config, parsed,);
          } catch (error) {
            throw new Error(`Failed to parse domain config ${domainPath}: ${(error as Error).message}`, {
              cause: error,
            },);
          }

          break; // First found wins per domain
        }
      }
    }
  }

  return config;
}

/**
 * Validate a domain config against its expected structure.
 * @param domain - The domain name (e.g., "server", "database")
 * @param parsed - The parsed config object
 * @param filePath - The file path for error messages
 * @throws {Error} If server.port is not a number in 0-65535.
 */
function validateServerDomain(parsed: Record<string, unknown>, filePath: string,): void {
  const server = parsed.server as Record<string, unknown> | undefined;
  if (server?.port === undefined) { return; }
  const port = Number(server.port,);
  if (isNaN(port,) || port < 0 || port > 65_535) {
    throw new Error(`Invalid server.port in ${filePath}: ${server.port as unknown as string}. Must be 0-65535`,);
  }
}

/**
 * Validate the database domain: the declared type only.
 *
 * `db.url` is NOT required for `db.type=postgres`: this build has no Postgres
 * runtime, so the configured type and URL are ignored (the runtime boots on
 * SQLite) and the operator is told so by a loud warning, not by a boot abort.
 * @param parsed
 * @param filePath
 * @returns void
 * @throws {Error} If db.type is not sqlite/postgres.
 */
function validateDatabaseDomain(parsed: Record<string, unknown>, filePath: string,): void {
  const db = parsed.db as Record<string, unknown> | undefined;
  if (!db) { return; }
  if (db.type !== undefined && !["sqlite", "postgres",].includes(db.type as string,)) {
    throw new Error(
      `Invalid db.type in ${filePath}: "${db.type as unknown as string}". Must be "sqlite" or "postgres"`,
    );
  }
}

/**
 * Validate the logging domain: level enum.
 * @param parsed
 * @param filePath
 * @returns void
 * @throws {Error} If logging.level is not a known level name.
 */
function validateLoggingDomain(parsed: Record<string, unknown>, filePath: string,): void {
  const logging = parsed.logging as Record<string, unknown> | undefined;
  if (
    logging?.level !== undefined &&
    !["trace", "debug", "info", "warn", "error", "fatal",].includes(logging.level as string,)
  ) {
    throw new Error(
      `Invalid logging.level in ${filePath}: "${logging
        .level as unknown as string}". Must be trace/debug/info/warn/error/fatal`,
    );
  }
}

/**
 * @param domain
 * @param parsed
 * @param filePath
 * @returns void
 * @throws {Error} If a domain config value is invalid.
 */
export function validateDomainConfig(domain: string, parsed: Record<string, unknown>, filePath: string,): void {
  // Validate domain-specific constraints
  switch (domain) {
    case "server": {
      validateServerDomain(parsed, filePath,);
      break;
    }

    case "db":
    case "database": {
      validateDatabaseDomain(parsed, filePath,);
      break;
    }

    case "logging": {
      validateLoggingDomain(parsed, filePath,);
      break;
    }

    case "headers": {
      const headers = parsed.headers as Record<string, unknown> | undefined;
      if (
        headers?.xFrameOptions !== undefined && headers.xFrameOptions !== null &&
        !["DENY", "SAMEORIGIN",].includes(headers.xFrameOptions as string,)
      ) {
        throw new Error(
          `Invalid headers.xFrameOptions in ${filePath}: "${headers
            .xFrameOptions as unknown as string}". Must be DENY or SAMEORIGIN`,
        );
      }

      break;
    }
      // Other domains have no specific validation constraints
  }
}
