// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Ports the server actually bound, stored at startup after the listeners
 * open. `publicOriginOf` prefers these over the configured defaults so an
 * instance without an explicit `server.publicOrigin` advertises the origin
 * it really serves on — including ephemeral (port 0) binds.
 *
 * Mirrors the `setEffectiveServerBind` / `resetEffectiveServerBindForTests`
 * pattern in `packages/core/src/config/state-dir.ts`, but stored separately:
 * the effective bind keeps the CONFIGURED port for stable state-dir slugs,
 * while this record carries the runtime-resolved listener ports.
 */

/** Listener ports this process actually bound. */
export interface AdvertisedBind {
  /** Port bound by the always-on HTTP listener. */
  httpPort?: number;
  /** Port bound by the HTTPS listener; absent when TLS is not configured. */
  httpsPort?: number;
}

let advertisedBind: AdvertisedBind | undefined;

/**
 * Store the ports bound by the HTTP/HTTPS listeners.
 * @param bind - resolved listener ports; omit when no listener is open
 */
export function setAdvertisedBind(bind?: AdvertisedBind,): void {
  advertisedBind = bind;
}

/**
 * Read the bind stored by {@link setAdvertisedBind}.
 * @returns the advertised bind, or undefined when unset
 */
export function getAdvertisedBind(): AdvertisedBind | undefined {
  return advertisedBind;
}

/** Test-only reset: clear the stored bind so derivations fall back to config. */
export function resetAdvertisedBindForTests(): void {
  advertisedBind = undefined;
}
