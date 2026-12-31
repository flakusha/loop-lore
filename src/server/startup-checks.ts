// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * One shared report for every startup activity. `bun run doctor` and
 * `/health/ready` both consume it, so a check cannot drift between them.
 * Optional-configured surfaces (providers, TLS, plugins, cron, inbound proxy,
 * watchdog) report `off` without failing a healthy unconfigured instance.
 */
import { sql, } from "kysely";
import fs from "node:fs";
import { dirname, } from "node:path";
import { getHealthCache, } from "../admin/provider-health";
import type { Config, } from "../config/schema";
import { resolveDbPath, resolveInstanceDir, } from "../config/state-dir";
import { getScheduler, } from "../cron/registry";
import type { Db, } from "../db";
import { getMigrationFiles, } from "../db/migrate";
import { getActiveStdioProxyListener, } from "../integrations/inbound/stdio-proxy-listener";
import { getIntegrityState, } from "../integrity/state";
import { registry, } from "../plugins/registry";
import { type SetupCheck, setupChecks, } from "../routes/setup/checks";
import { tuiLogPath, } from "../tui/log-path";
import { resolveAssetRoots, } from "./asset-roots";
import { frontendBundlePresent, } from "./init-asset-compression";
import { resolveWatchdogHealthUrl, watchdogBootMode, } from "./watchdog/boot";

export interface StartupCheck {
  id: string;
  ok: boolean;
  /** Required for operation; optional surfaces report off without failing. */
  required: boolean;
  hint?: string;
  /** Boot is still in progress — a 503, not a broken instance. */
  pending?: boolean;
}

export interface StartupReport {
  checks: StartupCheck[];
  paths: Record<string, string>;
  pending: string[];
  failures: string[];
  requiredOk: boolean;
  ready: boolean;
}

/** Stable ids published while boot is still in progress. */
export const STARTUP_CHECK_IDS = [
  "config.load",
  "state.dirs",
  "db.open",
  "db.schema",
  "db.data",
  "encryption.none-tier",
  "integrity",
  "provider.registry",
  "provider.health",
  "model.roles",
  "seeding",
  "tls",
  "plugins",
  "cron",
  "assets.roots",
  "frontend.build",
  "stdio.proxy",
  "watchdog",
  "tui.log",
] as const;

/** Boot transition owned by start.ts; resettable for parallel-safe tests. */
let bootReady = false;
/** @param ready - whether boot finished its gated work */
export function setStartupReady(ready = true,): void {
  bootReady = ready;
}

/** @returns current boot state */
export function isStartupReady(): boolean {
  return bootReady;
}

let discoveredSchema: string[] | undefined;
async function schemaNames(): Promise<string[]> {
  discoveredSchema ??= Object.keys(await getMigrationFiles(),);
  return discoveredSchema;
}

function check(
  id: string,
  required: boolean,
  ok: boolean,
  hint?: string,
  pending = false,
): StartupCheck {
  return { id, ok, required, hint, pending: pending || undefined, };
}

async function probe(
  id: string,
  required: boolean,
  fn: () => Promise<StartupCheck> | StartupCheck,
): Promise<StartupCheck> {
  try {
    return await fn();
  } catch (error) {
    return check(id, required, false, error instanceof Error ? error.message : String(error,),);
  }
}

/**
 * Map the six stable setup checks onto the report (ids never change). They are
 * status-only: secrets/providers/TLS may be unconfigured, and boot itself fails
 * closed where a missing secret actually blocks operation.
 */
function setupProjection(setup: SetupCheck[],): StartupCheck[] {
  return setup.map((s,) => check(s.id, false, s.ok, s.hint,));
}

async function schemaCheck(database: Db,): Promise<StartupCheck> {
  const discovered = await schemaNames();
  let applied: string[];
  try {
    const { rows, } = await sql<{ name: string }>`select name from kysely_migration`.execute(database,);
    applied = rows.map((row,) => row.name);
  } catch {
    return check("db.schema", true, false, "schema migrations not applied yet", !bootReady,);
  }

  const duplicates = applied.filter((name, i,) => applied.indexOf(name,) !== i);
  const orphaned = applied.filter((name,) => !discovered.includes(name,));
  const pending = discovered.filter((name,) => !applied.includes(name,));
  const issues = [
    duplicates.length > 0 ? `duplicate: ${duplicates.join(", ",)}` : "",
    orphaned.length > 0 ? `orphaned: ${orphaned.join(", ",)}` : "",
    pending.length > 0 ? `pending: ${pending.length}` : "",
  ].filter(Boolean,).join("; ",);

  return check("db.schema", true, issues === "", issues || `${applied.length}/${discovered.length} applied`,);
}

async function dataCheck(database: Db,): Promise<StartupCheck> {
  const { rows, } = await sql<{ table_name: string; to_version: number }>`
    select table_name, to_version from data_migrations`.execute(database,);

  const keys = rows.map((row,) => `${row.table_name}:${row.to_version}`);
  const duplicates = keys.filter((key, i,) => keys.indexOf(key,) !== i);
  return check(
    "db.data",
    true,
    duplicates.length === 0,
    duplicates.length > 0 ? `duplicate: ${duplicates.join(", ",)}` : `${keys.length} applied`,
  );
}

/**
 * Count the chats still at the plaintext `none` tier, so the operator can
 * schedule re-encryption. One indexed COUNT; before `chats` exists there is
 * nothing to count (the schema check reports that state).
 * @param database
 */
async function plaintextTierCheck(database: Db,): Promise<StartupCheck> {
  try {
    const { rows, } = await sql<{ n: number | bigint }>`select count(*) as n from chats where encryption_level = 'none'`
      .execute(database,);

    const count = Number(rows[0]?.n ?? 0,);
    return check(
      "encryption.none-tier",
      false,
      true,
      count > 0 ? `${count} chats still at encryption_level none (plaintext)` : undefined,
    );
  } catch {
    return check("encryption.none-tier", false, true,);
  }
}

/**
 * Collect the full report. All probes are read-only and individually guarded.
 * @param opts - loaded config, live DB, and optional precomputed setup checks
 * @returns checks, resolved paths, pending ids and aggregate readiness
 */
export async function collectStartupChecks(opts: {
  config: Config;
  database: Db;
  setup?: SetupCheck[];
},): Promise<StartupReport> {
  const { config, database, } = opts;
  const roots = resolveAssetRoots();
  const instanceDir = resolveInstanceDir(process.env, config.server,);
  const tuiLog = tuiLogPath(config.server,);
  const tuiLogPresent = fs.existsSync(tuiLog,);
  const paths = {
    instanceDir,
    db: resolveDbPath(process.env, config.server,),
    tuiLog,
    publicDir: roots.publicDir,
    docsDir: roots.docsDir,
  };

  const setup = opts.setup ?? await setupChecks(config, database,);
  const integrity = getIntegrityState();
  const proxy = getActiveStdioProxyListener();
  const mode = watchdogBootMode(process.env,);
  const checks = [
    ...setupProjection(setup,),
    check("config.load", true, typeof config.server?.port === "number",),
    await probe("state.dirs", true, () => {
      fs.accessSync(fs.existsSync(instanceDir,) ? instanceDir : dirname(instanceDir,), fs.constants.W_OK,);
      return check("state.dirs", true, true,);
    },),
    await probe("db.open", true, async () => {
      await sql`select 1`.execute(database,);
      return check("db.open", true, true,);
    },),
    await probe("db.schema", true, () => schemaCheck(database,),),
    await probe("db.data", true, () => dataCheck(database,),),
    await plaintextTierCheck(database,),
    check("integrity", true, integrity.verdict !== "fail", integrity.verdict,),
    check("provider.registry", false, getHealthCache().length > 0, `${getHealthCache().length} registered`,),
    await probe("seeding", false, async () => {
      const { rows, } = await sql<{ key: string }>`select key from system_config limit 1`.execute(database,);
      return check("seeding", false, rows.length > 0, rows.length > 0 ? undefined : "defaults not seeded",);
    },),
    check("plugins", false, true, `${registry.listPlugins().length} loaded`,),
    check("cron", false, true, `${getScheduler()?.getStatus().length ?? 0} jobs`,),
    check("assets.roots", true, fs.existsSync(roots.publicDir,), `${roots.publicDir}`,),
    check("frontend.build", true, frontendBundlePresent(roots.publicDir,), "no hashed bundle", !bootReady,),
    check("stdio.proxy", false, proxy !== undefined, proxy ? `${proxy.port}` : "off",),
    check("watchdog", false, true, `${mode} → ${resolveWatchdogHealthUrl(config.server?.port ?? 0,)}`,),
    check("tui.log", false, tuiLogPresent, tuiLogPresent ? tuiLog : `missing: ${tuiLog}`,),
  ];

  const pending = checks.filter((c,) => c.pending).map((c,) => c.id);
  const failures = checks.filter((c,) => !c.ok && !c.pending).map((c,) => c.id);
  const requiredOk = !checks.some((c,) => c.required && !c.ok && !c.pending);
  return { checks, paths, pending, failures, requiredOk, ready: bootReady && requiredOk && pending.length === 0, };
}
