// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 364
// Cohesive loader module: scan, single load + rollback, approval state,
// dispatch, shutdown.
/**
 * Plugin Loader — Scans plugin directories, loads manifests, calls lifecycle hooks
 *
 * Discovery order: core → community → local.
 * Shutdown: reverse order (local → community → core).
 * @module plugin-loader
 */
import type { Kysely, } from "kysely";
import { existsSync, readdirSync, } from "node:fs";
import { isAbsolute, join, } from "node:path";
import { skillsTool, } from "../../../../src/agents/skills/tool";
import { PluginStatus, } from "../../../../src/db/enums";
import type { DB, } from "../../../../src/db/schema";
import { characterCreationTool, } from "../../../../src/generation/tools/create-character";
import { itemCreationTool, } from "../../../../src/generation/tools/create-item";
import { locationCreationTool, } from "../../../../src/generation/tools/create-location";
import { worldCreationTool, } from "../../../../src/generation/tools/create-world";
import { giveItemTool, } from "../../../../src/generation/tools/give-item";
import { placeItemTool, } from "../../../../src/generation/tools/place-item";
import {
  rpgInventoryListTool,
  rpgTradeBalanceTool,
  rpgTradeOffersTool,
} from "../../../../src/generation/tools/rpg-inventory";
import { rpgLootClaimTool, rpgStealAttemptTool, } from "../../../../src/generation/tools/rpg-loot";
import {
  rpgTradeOfferAcceptTool,
  rpgTradeOfferCancelTool,
  rpgTradeOfferCreateTool,
  rpgTransferCurrencyTool,
} from "../../../../src/generation/tools/rpg-mutate";
import { writeMemoryNoteTool, } from "../../../../src/generation/tools/write-memory-note";
import { askUserTool, } from "../../../../src/harness/ask-user-tool";
import { optInExternalTools, } from "../../../../src/harness/web-tools";
import type { TranslatorFn, } from "../../../../src/i18n/types";
import { getLogger, } from "../../../../src/logger";
import { mergePluginConfig, } from "./config-merge";
import { defaultPluginStatus, readStoredPluginConfig, resolveStoredPluginConfig, } from "./config-store";
import { warnOnInvalidManifest, } from "./manifest-validator";
import { registry, } from "./registry";
import { normalizePluginRoutePath, } from "./registry-policy";
import { checkRouteAccess, type PluginCaller, } from "./route-access";
import { type LoadAllPluginsOpts, warnIfAccessFieldsAreInert, } from "./solo-mode-warning";
import type { PluginLogger, PluginManifest, PluginOrigin, } from "./types";

import { planAddTool, planAdvanceTool, planListTool, } from "../../../../src/generation/tools/planning";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 370
// dispatch, shutdown.
/**
 * Plugin Loader — Scans plugin directories, loads manifests, calls lifecycle hooks
 *
 * Discovery order: core → community → local.
 * Shutdown: reverse order (local → community → core).
 * @module plugin-loader
 */

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 370
// dispatch, shutdown.
/**
 * Plugin Loader — Scans plugin directories, loads manifests, calls lifecycle hooks
 *
 * Discovery order: core → community → local.
 * Shutdown: reverse order (local → community → core).
 * @module plugin-loader
 */
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 370
// dispatch, shutdown.
/**
 * Plugin Loader — Scans plugin directories, loads manifests, calls lifecycle hooks
 *
 * Discovery order: core → community → local.
 * Shutdown: reverse order (local → community → core).
 * @module plugin-loader
 */


// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 390
// dispatch, shutdown.
/**
 * Plugin Loader — Scans plugin directories, loads manifests, calls lifecycle hooks
 *
 * Discovery order: core → community → local.
 * Shutdown: reverse order (local → community → core).
 * @module plugin-loader
 */
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 370
// dispatch, shutdown.
/**
 * Plugin Loader — Scans plugin directories, loads manifests, calls lifecycle hooks
 *
 * Discovery order: core → community → local.
 * Shutdown: reverse order (local → community → core).
 * @module plugin-loader
 */
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 370
// dispatch, shutdown.
/**
 * Plugin Loader — Scans plugin directories, loads manifests, calls lifecycle hooks
 *
 * Discovery order: core → community → local.
 * Shutdown: reverse order (local → community → core).
 * @module plugin-loader
 */
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 370
// dispatch, shutdown.
/**
 * Plugin Loader — Scans plugin directories, loads manifests, calls lifecycle hooks
 *
 * Discovery order: core → community → local.
 * Shutdown: reverse order (local → community → core).
 * @module plugin-loader
 */

/** Ordered list of plugin names for shutdown (reverse) */
const loadOrder: string[] = [];
/** Whether {@link loadAllPlugins} already ran since the last unload. */
let allPluginsLoaded = false;

/** Names whose `onLoad` has already run, so deferred init stays one-shot. */
const initializedPlugins = new Set<string>();

const PLUGIN_DIRS: { origin: PluginOrigin; dir: string }[] = [{ origin: "core", dir: "plugins/core", }, {
  origin: "community",
  dir: "plugins/community",
}, { origin: "local", dir: "plugins/local", },];

/** Append operator-configured extra roots (origin `local`) after `base`. */
function withExtraRoots(
  base: { origin: PluginOrigin; dir: string }[],
  extraRoots?: string[],
): { origin: PluginOrigin; dir: string }[] {
  const extra = (extraRoots ?? []).filter((dir,) => dir.trim() !== "").map((dir,) => ({
    origin: "local" as const,
    dir,
  }));

  return extra.length === 0 ? base : [...base, ...extra,];
}

/** Resolve a plugin root: absolute as-is, relative from the repo root. */
function resolvePluginDir(dir: string,): string {
  return isAbsolute(dir,) ? dir : join(import.meta.dir, "..", "..", "..", "..", dir,);
}

/**
 * @param pluginName
 */
function makeLogger(pluginName: string,): PluginLogger {
  const log = getLogger();
  return {
    info: (msg, meta,) => {
      log.info({ ...meta, plugin: pluginName, message: msg, },);
    },
    warn: (msg, meta,) => {
      log.warn({ ...meta, plugin: pluginName, message: msg, },);
    },
    error: (msg, meta,) => {
      log.error({ ...meta, plugin: pluginName, message: msg, },);
    },
    debug: (msg, meta,) => {
      log.debug({ ...meta, plugin: pluginName, message: msg, },);
    },
  };
}

/**
 * Load all plugins from all 3 directories.
 * Call once at startup, after DB is ready.
 *
 * Approval is decided per plugin by isPluginActive, scoped by (name, origin).
 * @param db
 * @param opts - load options (see {@link LoadAllPluginsOpts})
 * @returns Nothing.
 */
export async function loadAllPlugins(db: Kysely<DB>, opts: LoadAllPluginsOpts = {},): Promise<void> {
  const log = getLogger();
  // Boot-time entry point: a second call would append every manifest
  // extension and core tool again (the registry only appends).
  if (allPluginsLoaded) return;
  loadOrder.length = 0;

  for (const { origin, dir, } of withExtraRoots(PLUGIN_DIRS, opts.roots,)) {
    const fullDir = resolvePluginDir(dir,);
    if (!existsSync(fullDir,)) {
      log.debug({ message: `Plugin dir not found — skipping`, dir, },);
      continue;
    }

    for (const pluginName of pluginDirNames(fullDir,)) {
      await loadSinglePlugin(db, pluginName, join(fullDir, pluginName,), origin,);
    }
  }

  // Register builtin core tools (model-visible, executed with per-request ctx).
  const coreTools = [
    writeMemoryNoteTool,
    characterCreationTool,
    worldCreationTool,
    locationCreationTool,
    itemCreationTool,
    placeItemTool,
    giveItemTool,
    rpgInventoryListTool,
    rpgTradeBalanceTool,
    rpgTradeOffersTool,
    rpgTransferCurrencyTool,
    rpgTradeOfferCreateTool,
    rpgTradeOfferAcceptTool,
    rpgTradeOfferCancelTool,
    rpgLootClaimTool,
    rpgStealAttemptTool,
    planAddTool,
    planListTool,
    planAdvanceTool,
    skillsTool,
    askUserTool,
  ];

  coreTools.push(...optInExternalTools(),);
  registry.addTools("core", coreTools,);

  allPluginsLoaded = true;

  // Routes are only registered by now, so this is the earliest point at which
  // the declared-but-unenforceable set is known.
  warnIfAccessFieldsAreInert(opts,);
}

/**
 * Sorted subdirectory names under a plugin root — the per-plugin folders.
 * @param fullDir - Resolved plugin root directory
 * @returns Directory names in deterministic code-point order.
 */
function pluginDirNames(fullDir: string,): string[] {
  const entries = readdirSync(fullDir, { withFileTypes: true, },);
  const names = entries.filter((e,) => e.isDirectory()).map((e,) => e.name);
  // localeCompare picks different winners under tr-TR; migration discovery
  // uses the same code-point ordering.
  names.sort((a, b,) => a < b ? -1 : a > b ? 1 : 0);
  return names;
}

/** One plugin manifest found on disk by {@link scanAvailablePlugins}. */
export interface AvailablePlugin {
  manifest: PluginManifest;
  origin: PluginOrigin;
  directory: string;
}

/** Options for {@link scanAvailablePlugins}. */
export interface ScanAvailablePluginsOpts {
  /**
   * Override the scanned roots (`origin` + `dir` pairs). Absolute dirs are
   * used as-is; relative ones resolve from the repo root like the loader's
   * own defaults. Tests drive discovery against temp-dir fixtures and never
   * scan the repo tree.
   */
  roots?: { origin: PluginOrigin; dir: string }[];
  /**
   * Additional scan roots appended after `roots` (or the built-in
   * defaults), with the `local` origin. Mirrors `config.plugins.roots`.
   */
  extraRoots?: string[];
}

/**
 * Scan plugin directories for manifests on disk.
 *
 * Reads `plugin.ts` the same way the loader does (an import is the only
 * manifest source) but registers nothing: the result is the raw
 * available-on-disk view the discover/install routes filter by registry
 * membership. Broken directories (no entry point, no named manifest, a
 * throwing import) are skipped with the loader's visibility, not fatal.
 * @param opts - Scan options (root override, see {@link ScanAvailablePluginsOpts})
 * @returns One entry per distinct manifest name; first dir on disk wins.
 */
export async function scanAvailablePlugins(opts: ScanAvailablePluginsOpts = {},): Promise<AvailablePlugin[]> {
  const available = new Map<string, AvailablePlugin>();

  for (const { origin, dir, } of withExtraRoots(opts.roots ?? PLUGIN_DIRS, opts.extraRoots,)) {
    await scanPluginRoot({ origin, dir, available, },);
  }

  return [...available.values(),];
}

/** Inputs for {@link scanPluginRoot}. */
interface ScanPluginRootOpts {
  origin: PluginOrigin;
  dir: string;
  /** Accumulator the scan adds every distinct named manifest to. */
  available: Map<string, AvailablePlugin>;
}

/**
 * Scan one plugin root, adding every distinct named manifest to `available`.
 * @param opts - Root, origin, and the shared accumulator
 */
async function scanPluginRoot({ origin, dir, available, }: ScanPluginRootOpts,): Promise<void> {
  const log = getLogger();
  const fullDir = resolvePluginDir(dir,);
  if (!existsSync(fullDir,)) {
    log.debug({ message: `Plugin dir not found — skipping`, dir, },);
    return;
  }

  for (const pluginName of pluginDirNames(fullDir,)) {
    const found = await readPluginManifest(join(fullDir, pluginName,), origin,);
    // The registry keys by manifest name, so a second dir with the same
    // name is unreachable — first dir on disk wins.
    if (!found || available.has(found.manifest.name,)) continue;

    available.set(found.manifest.name, found,);
  }
}

/**
 * Import one plugin directory's manifest, or undefined when the directory
 * cannot be discovered (no entry point, no named manifest, throwing import).
 * @param directory - The per-plugin directory
 * @param origin - Origin recorded on the result
 * @returns The available-plugin record, or undefined to skip the directory.
 */
async function readPluginManifest(directory: string, origin: PluginOrigin,): Promise<AvailablePlugin | undefined> {
  const pluginFile = join(directory, "plugin.ts",);
  if (!existsSync(pluginFile,)) return undefined;

  try {
    const mod = (await import(/* @vite-ignore */ pluginFile)) as Record<string, unknown>;
    const manifest = mod.plugin as PluginManifest | undefined;
    if (!manifest?.name) return undefined;
    const warn = (msg: string, meta?: Record<string, unknown>,): void => getLogger().warn(msg, meta,);
    if (warnOnInvalidManifest(manifest, warn, { origin, },)) return undefined;

    return { manifest, origin, directory, };
  } catch (error) {
    // A directory whose entry point throws cannot be discovered — the
    // loader would refuse it too. Name it, then skip.
    getLogger().warn(`Failed to import plugin for discovery`, { plugin: pluginFile, origin, error: String(error,), },);

    return undefined;
  }
}

/**
 * Normalize a caught value into an Error that keeps its stack.
 * @param error
 * @returns the error, with the original stack preserved
 */
function asError(error: unknown,): Error {
  return error instanceof Error ? error : new Error(String(error,),);
}

/**
 * Load a single plugin from its directory: manifest, hooks, and state.
 * Exported for tests, which drive it with temp-dir fixtures.
 * @param db
 * @param pluginName
 * @param pluginDir
 * @param origin
 * @returns Nothing.
 */
export async function loadSinglePlugin(
  db: Kysely<DB>,
  pluginName: string,
  pluginDir: string,
  origin: PluginOrigin,
): Promise<void> {
  const log = getLogger();
  const pluginFile = join(pluginDir, "plugin.ts",);
  if (!existsSync(pluginFile,)) {
    // A plugin directory without an entry point is a broken plugin, not a
    // directory to skip silently — name it so the operator sees it.
    log.warn(`Plugin directory has no plugin.ts — skipping`, { plugin: pluginName, origin, directory: pluginDir, },);

    return;
  }

  // Held outside the try so the catch can roll back a partial registration.
  let registeredName: string | undefined;

  try {
    const mod = (await import(/* @vite-ignore */ pluginFile)) as Record<string, unknown>;
    const manifest = mod.plugin as PluginManifest | undefined;
    if (!manifest?.name) {
      log.warn(`Invalid plugin manifest — no plugin manifest with a name was exported`, {
        plugin: pluginName,
        origin,
        directory: pluginDir,
      },);

      return;
    }

    const warn = (msg: string, meta?: Record<string, unknown>,): void => log.warn(msg, meta,);
    if (warnOnInvalidManifest(manifest, warn, { plugin: pluginName, origin, directory: pluginDir, },)) {
      return;
    }

    // Reserved built-in namespaces (e.g. "core") must not be claimed by a
    // community/local plugin — doing so overwrites the built-in definitions.
    if (origin !== "core" && manifest.name === "core") {
      log.warn({ message: `Plugin name "core" is reserved for built-ins`, pluginName, origin, },);
      return;
    }

    // First registration wins across origins. PLUGIN_DIRS loads core first, so
    // core normally keeps its name; if a caller loads community-first, that
    // registration stands and a later core load is skipped (no cross-origin
    // replacement either way). Same-origin reloads still overwrite.
    const existing = registry.getPlugin(manifest.name,);
    if (existing && existing.origin !== origin) {
      log.warn({
        message: `Plugin name already registered by another origin — skipping`,
        plugin: manifest.name,
        origin,
        existingOrigin: existing.origin,
        directory: pluginDir,
      },);

      return;
    }

    registeredName = manifest.name;
    registry.register({ manifest, origin, directory: pluginDir, },);
    // Approval is origin-scoped: a community/local plugin only runs once
    // plugin_state says so (see persistPluginState / isPluginActive).
    const approved = await isPluginActive({ db, name: manifest.name, origin, },);
    registry.setEnabled(manifest.name, approved,);
    registerManifestExtensions(manifest,);

    // `onLoad` is code execution with a live `db` handle, so it runs only for
    // an approved plugin. An unapproved one is inert: nothing is served while
    // it is disabled, and the admin enable route performs this deferred init.
    if (approved) {
      await initializePlugin({ db, manifest, origin, },);
    } else {
      log.warn({ message: `Plugin is not approved — onLoad deferred until enabled`, plugin: manifest.name, origin, },);
    }

    loadOrder.push(manifest.name,);
    log.info({ message: `Loaded plugin`, plugin: manifest.name, origin, },);
    await persistPluginState({ db, name: manifest.name, origin, },);
  } catch (error) {
    // RegistryStore keys every definition Map by plugin name, so removing the
    // plugin also drops both the manifest extensions and anything `onLoad`
    // registered before it threw. `onUnload` is deliberately NOT called: the
    // plugin never finished loading, so its teardown state is undefined.
    if (registeredName) {
      initializedPlugins.delete(registeredName,);
      registry.unregister(registeredName,);
    }

    // The error object carries the stack — String(error) drops it.
    log.error(`Failed to load plugin`, asError(error,), { plugin: pluginName, origin, directory: pluginDir, },);
  }
}

/** Inputs for {@link initializePlugin}. */
export interface InitializePluginOpts {
  db: Kysely<DB>;
  manifest: PluginManifest;
  origin: PluginOrigin;
}

/**
 * Run a loaded plugin's `onLoad` once, with the effective config.
 *
 * Only ever called for an approved plugin: an unapproved plugin must not
 * execute code, so its initialization is deferred to the admin enable route,
 * which calls this in the plugin's stead. Idempotent — a plugin whose `onLoad`
 * already ran is left alone, so disable→enable does not re-register.
 * @param opts
 * @param opts.db
 * @param opts.manifest
 * @param opts.origin - Origin whose stored config may be read
 */
export async function initializePlugin({ db, manifest, origin, }: InitializePluginOpts,): Promise<void> {
  if (initializedPlugins.has(manifest.name,) || typeof manifest.onLoad !== "function") return;

  // FEAT-051: merge any admin-stored config over manifest defaults so the
  // hook (and required-key enforcement) sees the effective config.
  const storedConfig = await resolveStoredPluginConfig(await readStoredPluginConfig(db, manifest.name, origin,),);

  try {
    await manifest.onLoad({
      db,
      config: mergePluginConfig(manifest.config ?? {}, storedConfig, manifest.configSchema,),
      logger: makeLogger(manifest.name,),
      registerTool: (def,) => {
        registry.addTools(manifest.name, [def,],);
      },
      registerAgentRole: (def,) => {
        registry.addAgentRoles(manifest.name, [def,],);
      },
      registerApiRoute: (def,) => {
        registry.addRoutes(manifest.name, [def,],);
      },
      registerUiComponent: (def,) => {
        registry.addUIComponents(manifest.name, [def,],);
      },
      registerEventHandler: (def,) => {
        registry.addEventHandlers(manifest.name, [def,],);
      },
      registerPromptInterceptor: (def,) => {
        registry.addPromptInterceptors(manifest.name, [def,],);
      },
    },);
  } catch (error) {
    // Roll back the definitions the failed onLoad appended: `unregister`
    // drops them, then the plugin is rebuilt from its manifest (it stays
    // loaded and enabled) so a retry starts from the same state instead of
    // appending duplicates.
    const registered = registry.getPlugin(manifest.name,);
    registry.unregister(manifest.name,);
    if (registered) {
      registry.register({
        manifest: registered.manifest,
        origin: registered.origin,
        directory: registered.directory,
      },);

      registry.setEnabled(manifest.name, true,);
      registerManifestExtensions(registered.manifest,);
    }

    throw error;
  }

  initializedPlugins.add(manifest.name,);
}

/**
 * Reset the one-shot init marker so a retried enable can re-run onLoad.
 * Mirrors the loader's rollback without dropping the registered manifest.
 * @param name
 */
export function resetPluginInit(name: string,): void {
  initializedPlugins.delete(name,);
}

/**
 * Whether the plugin's `onLoad` has run, so an uninstall's `onUnload` is real
 * teardown rather than teardown-without-setup.
 * @param name
 */
export function isPluginInitialized(name: string,): boolean {
  return initializedPlugins.has(name,);
}

/**
 * Forget a plugin's loader bookkeeping after an explicit uninstall: drop it
 * from the shutdown order and clear its one-shot init marker. Dropping the
 * registry entry itself stays the caller's job (`registry.unregister`).
 * @param name
 */
export function forgetLoadedPlugin(name: string,): void {
  const at = loadOrder.indexOf(name,);
  if (at >= 0) loadOrder.splice(at, 1,);
  initializedPlugins.delete(name,);
}

/**
 * Register static extension points declared in a plugin manifest.
 * @param manifest
 * @throws When the plugin origin cannot register a declared extension point.
 */
function registerManifestExtensions(manifest: PluginManifest,): void {
  if (manifest.migrations?.length) registry.addMigrations(manifest.name, manifest.migrations,);
  if (manifest.apiRoutes?.length) registry.addRoutes(manifest.name, manifest.apiRoutes,);
  if (manifest.tools?.length) registry.addTools(manifest.name, manifest.tools,);
  if (manifest.agentRoles?.length) registry.addAgentRoles(manifest.name, manifest.agentRoles,);
  if (manifest.uiComponents?.length) registry.addUIComponents(manifest.name, manifest.uiComponents,);
  if (manifest.eventHandlers?.length) registry.addEventHandlers(manifest.name, manifest.eventHandlers,);
  if (manifest.promptInterceptors?.length) {
    registry.addPromptInterceptors(manifest.name, manifest.promptInterceptors,);
  }
}

/** Inputs for the plugin_state approval read/write pair. */
interface PluginApprovalOpts {
  db: Kysely<DB>;
  name: string;
  origin: PluginOrigin;
}

/**
 * Persist a new plugin to plugin_state if not already tracked (best-effort).
 * Only `core` self-approves; community/local land disabled until an admin
 * enables them, so dropping a directory in can never activate a plugin.
 * @param opts
 * @param opts.db
 * @param opts.name
 * @param opts.origin
 */
async function persistPluginState({ db, name, origin, }: PluginApprovalOpts,): Promise<void> {
  // Same origin rule the config route's own insert uses (defaultPluginStatus),
  // so a plugin row written by either path lands in the same state.
  const status = defaultPluginStatus(origin,);
  const selfApproved = status === PluginStatus.Active;
  try {
    await db.insertInto("plugin_state",).values({
      name,
      origin,
      status,
      enabled_at: selfApproved ? new Date().toISOString() : null,
    },) // Rows are keyed by (name, origin): a same-named plugin from another
      // origin has its own row and its own admin decision.
      .onConflict((oc,) => oc.columns(["name", "origin",],).doNothing()).execute();
  } catch (error) {
    // Best-effort, but never silent: a caller that assumes the row landed
    // would otherwise run a plugin whose approval state it never learned.
    getLogger().error(`Failed to persist plugin state`, asError(error,), { plugin: name, origin, },);
  }
}

/**
 * Whether an error means the plugin_state table does not exist yet (fresh DB
 * before migrations ran). Only this case may fall back to the origin default.
 * @param error - The caught DB error
 * @returns True when the failure is a missing-table error
 */
function isMissingPluginStateTable(error: unknown,): boolean {
  return error instanceof Error && /no such table/i.test(error.message,);
}

/**
 * Whether a plugin may run. The persisted row is read by (name, origin), so
 * an active core row cannot approve a same-name community/local plugin. A
 * name/origin pair with no row falls back to the origin default: only `core`
 * self-approves on first sight.
 *
 * Backfill policy (migration 111): pre-111 rows have NULL origin and match no
 * origin. They never enable non-core plugins (admin re-approval required);
 * core keeps its self-approval default when no matching row exists. The
 * in-memory collision guard in loadSinglePlugin stays as defense in depth.
 *
 * Fails CLOSED on unexpected DB errors (BUG-ispluginactive-fails-open): a
 * transient fault must not re-approve an admin-disabled core plugin. Only the
 * pre-migration first boot (plugin_state table absent) uses the origin default.
 * @param opts
 * @param opts.db
 * @param opts.name
 * @param opts.origin
 */
async function isPluginActive({ db, name, origin, }: PluginApprovalOpts,): Promise<boolean> {
  try {
    const row = await db.selectFrom("plugin_state",).select("status",).where("name", "=", name,).where(
      "origin",
      "=",
      origin,
    ).executeTakeFirst();

    if (row) return row.status === PluginStatus.Active;
  } catch (error) {
    if (!isMissingPluginStateTable(error,)) {
      getLogger().error("plugin_state read failed — failing closed", asError(error,), { plugin: name, origin, },);

      return false;
    }
    // plugin_state may not exist on first boot — fall through to the origin default.
  }

  // No row (or pre-migration first boot): the only origin-dependent decision
  // is the default. Log it with the origin so the fallback is auditable.
  const approved = defaultPluginStatus(origin,) === PluginStatus.Active;
  getLogger().debug({ message: `No plugin_state row — applying origin default`, plugin: name, origin, approved, },);
  return approved;
}

/** Options for {@link dispatchPluginRoute}. */
export interface DispatchPluginRouteOpts {
  request: Request;
  /** Identity resolved by the Elysia auth derive. Omitted → anonymous. */
  caller?: PluginCaller;
  /** Request-locale translator, so denial bodies are i18n'd like every other route. */
  t?: TranslatorFn;
}

/**
 * Dispatch a request against all registered plugin routes (enabled only).
 *
 * First match on path + method wins. A matched route declaring `requiresAuth`
 * or `permissions` that the caller does not satisfy short-circuits with a
 * 401/403 and its handler is never invoked. See `./route-access`.
 * @param opts - dispatch options
 * @param opts.request - incoming `Request` to match against registered routes
 * @param opts.caller - identity used to enforce `requiresAuth` / `permissions`
 * @param opts.t - translator used to localise the denial response
 * @returns {Promise<Response | null>}
 */
export async function dispatchPluginRoute({ request, caller, t, }: DispatchPluginRouteOpts,): Promise<Response | null> {
  const url = new URL(request.url,);
  // Routes are registered normalized (trailing slash collapsed), so the
  // incoming path is normalized the same way before the exact compare
  // (BUG-fix-plugins-define-plugin-route-matching-semantics).
  const pathname = normalizePluginRoutePath(url.pathname,);
  // O(1) candidates lookup keyed by method + normalized path
  // (gap-audit E6). Candidates are in plugin-grouped registration order and
  // include disabled plugins; enablement is checked per candidate below, so
  // the first-ENABLED-wins semantics of the linear `getEnabledRoutes()` scan
  // are preserved exactly and runtime `setEnabled` flips stay visible at
  // dispatch time.
  for (const { plugin, route, } of registry.getRouteCandidates(request.method, pathname,)) {
    if (!registry.isEnabled(plugin,)) continue;

    const denial = checkRouteAccess({ route, request, caller, t, origin: registry.getPlugin(plugin,)?.origin, },);

    if (denial) return denial;

    // `caller` is what lets a handler do row-level authorization; route-level
    // gating alone cannot tell it whose data it is allowed to touch.
    const result = await route.handler(request, caller,);
    if (result) return result;
  }

  return null;
}

/**
 * Shutdown all plugins in reverse load order
 * @returns {Promise<void>}
 */
export async function unloadAllPlugins(): Promise<void> {
  for (const name of loadOrder.reverse()) {
    const plugin = registry.getPlugin(name,);
    // A deferred (unapproved) plugin never ran onLoad, so running its
    // onUnload would be teardown without setup. A plugin without onLoad
    // keeps the legacy path.
    const setupRan = typeof plugin?.manifest.onLoad !== "function" || initializedPlugins.has(name,);
    if (plugin?.manifest.onUnload && setupRan) {
      try {
        await plugin.manifest.onUnload();
      } catch (error) {
        // Best-effort shutdown: one plugin's teardown failure must not stop
        // the rest — but it must be visible.
        getLogger().error(`Plugin onUnload failed — continuing shutdown`, asError(error,), { plugin: name, },);
      }
    }
  }

  registry.unregisterAll();
  loadOrder.length = 0;
  initializedPlugins.clear();
  allPluginsLoaded = false;
}

/** List all loaded plugins (for registry API routes) */

export { registry, } from "./registry";
