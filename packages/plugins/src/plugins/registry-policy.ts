// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { LoadedPlugin, PluginCapability, PluginOrigin, RouteDefinition, WriteAuthority, } from "./types";

/** Extension points allowed for each plugin provenance. */
export const PLUGIN_ORIGIN_CAPABILITIES = {
  // Prompt interceptors write into every prompt, so community plugins are
  // denied exactly like migrations until a worker bridge can isolate them.
  core: ["routes", "tools", "agentRoles", "uiComponents", "eventHandlers", "migrations", "promptInterceptors"],
  community: ["routes", "tools", "agentRoles", "uiComponents", "eventHandlers"],
  local: ["routes", "tools", "agentRoles", "uiComponents", "eventHandlers", "migrations", "promptInterceptors"],
} as const satisfies Record<PluginOrigin, readonly PluginCapability[]>;

/**
 * Strongest write authority each origin may exercise on any extension point.
 * Community is capped at create-update; delete is off by default and cannot
 * be granted by a plugin declaration — only by changing this policy.
 */
export const PLUGIN_ORIGIN_WRITE_AUTHORITY: Record<PluginOrigin, WriteAuthority> = {
  core: "delete",
  community: "create-update",
  local: "delete",
};

const AUTHORITY_RANK: Record<WriteAuthority, number> = { read: 0, "create-update": 1, delete: 2, };

/** Whether an origin may exercise `authority` on an extension point. */
export function isWriteAuthorityAllowed(origin: PluginOrigin, authority: WriteAuthority,): boolean {
  return AUTHORITY_RANK[authority] <= AUTHORITY_RANK[PLUGIN_ORIGIN_WRITE_AUTHORITY[origin]];
}

/** Why a plugin registration was refused by its origin policy. */
export type PluginTrustRefusalReason = "capability" | "public-route" | "write-authority";

/** Identifiers carried by a {@link PluginTrustRefusal}; never bodies, prompts or credentials. */
export interface PluginTrustRefusalOpts {
  readonly reason: PluginTrustRefusalReason;
  readonly pluginName: string;
  readonly origin: PluginOrigin;
  readonly capability?: PluginCapability;
  readonly authority?: WriteAuthority;
  readonly route?: string;
}

/** Human-readable refusal, identifiers only — never bodies, prompts or credentials. */
function refusalMessage(opts: PluginTrustRefusalOpts,): string {
  switch (opts.reason) {
    case "capability":
      return `Plugin "${opts.pluginName}" (${opts.origin}) cannot register ${opts.capability}`;
    case "write-authority":
      return `Plugin "${opts.pluginName}" (${opts.origin}) cannot ${opts.authority} via ${opts.capability}`;
    case "public-route":
      return `Plugin "${opts.pluginName}" (${opts.origin}) route ${opts.route} must declare requiresAuth or permissions`;
  }
}

/** A community plugin attempted a registration its origin does not grant. */
export class PluginTrustRefusal extends Error {
  readonly reason: PluginTrustRefusalReason;
  readonly pluginName: string;
  readonly origin: PluginOrigin;
  readonly capability?: PluginCapability;
  readonly authority?: WriteAuthority;
  readonly route?: string;

  /** @param opts - refusal reason and identifiers only */
  constructor(opts: PluginTrustRefusalOpts,) {
    super(refusalMessage(opts,),);
    this.name = "PluginTrustRefusal";
    this.reason = opts.reason;
    this.pluginName = opts.pluginName;
    this.origin = opts.origin;
    this.capability = opts.capability;
    this.authority = opts.authority;
    this.route = opts.route;
  }
}

/** Refuse a community route that declares neither `requiresAuth` nor `permissions`; core and
 * local keep their existing public-by-default behaviour.
 * @param plugins - loaded plugins keyed by manifest name
 * @param pluginName - registering plugin
 * @param defs - route definitions about to be registered
 */
export function assertCommunityRouteAccess(
  plugins: ReadonlyMap<string, LoadedPlugin>,
  pluginName: string,
  defs: readonly RouteDefinition[],
): void {
  const plugin = plugins.get(pluginName);
  if (plugin?.origin !== "community") { return; }
  const open = defs.find((def,) => def.requiresAuth === undefined && !def.permissions?.length,);
  if (!open) { return; }
  throw new PluginTrustRefusal({
    reason: "public-route",
    pluginName,
    origin: plugin.origin,
    route: `${open.method} ${normalizePluginRoutePath(open.path,)}`,
  });
}

/**
 * Normalize a plugin route path for registration and dispatch: collapse a
 * trailing slash so `/widget/` and `/widget` are the same route
 * (BUG-fix-plugins-define-plugin-route-matching-semantics).
 * @param path - registered or requested path
 * @returns the normalized path (root "/" is preserved)
 */
export function normalizePluginRoutePath(path: string,): string {
  if (path.length > 1 && path.endsWith("/",)) { return path.slice(0, -1,); }
  return path;
}

/**
 * Reject parameterized plugin route paths at registration time.
 *
 * Plugin routes are matched by exact (normalized) path only — a `:param`
 * segment can never match, so registering one is a latent 404. Failing here
 * turns the silent dead route into a load-time error naming the plugin.
 * @param {string} pluginName
 * @param {string} path
 * @throws {Error} When any path segment starts with ":"
 * @returns {void}
 */
export function assertPluginRoutePath(pluginName: string, path: string,): void {
  const parameterized = path.split("/",).some((segment,) => segment.startsWith(":",),);
  if (parameterized) {
    throw new Error(
      `Plugin "${pluginName}" route path "${path}" contains a :param segment. ` +
        "Plugin routes are matched by exact normalized path only and cannot take URL parameters; " +
        "pass the id in the query string or body instead.",
    );
  }
}

/**
 * Assert that a registered plugin may register an extension point.
 * @param {ReadonlyMap<string, LoadedPlugin>} plugins
 * @param {string} pluginName
 * @param {PluginCapability} capability
 * @throws {Error}
 * @throws {Error}
 * @returns {void}
 */
export function assertPluginCanRegister(
  plugins: ReadonlyMap<string, LoadedPlugin>,
  pluginName: string,
  capability: PluginCapability,
): void {
  const plugin = plugins.get(pluginName);
  if (!plugin && pluginName !== "core") {
    throw new Error(`Cannot register ${capability} for unregistered plugin "${pluginName}"`);
  }

  const origin = plugin?.origin ?? "core";
  if (!PLUGIN_ORIGIN_CAPABILITIES[origin].some((allowed) => allowed === capability)) {
    throw new PluginTrustRefusal({ reason: "capability", pluginName, origin, capability, });
  }
}
