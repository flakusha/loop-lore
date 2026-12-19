// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Startup seam for the video release hook: compose a fresh per-render
 * coordinator from the live external-server manager's instances. One explicit
 * registration at boot; no global manager and no synthesized instances.
 */
import {
  buildMultiBackendCoordinator,
  type ComposedMultiBackend,
} from "../llm/multi-backend-composition";
import type { ServerInstance, } from "../services/server-external-manager/types";

/** Live instance accessor registered once by the composition root. */
type InstanceSource = () => readonly ServerInstance[];

let instanceSource: InstanceSource | undefined;

/**
 * Register the boot-time live instance source.
 * @param source - accessor over the external manager's active instances
 */
export function setVideoBackendInstances(source: InstanceSource,): void {
  instanceSource = source;
}

/**
 * Test-only reset; the returned handle restores the previous registration.
 * @returns restore handle
 */
export function __resetVideoBackendInstancesForTests(): () => void {
  const previous = instanceSource;
  instanceSource = undefined;
  return () => {
    instanceSource = previous;
  };
}

/**
 * Compose this render's coordinator. Unset, or no locally owned backend live,
 * leaves the legacy single-target release path in place.
 * @returns a fresh coordinator, or undefined when nothing local is registered
 */
export function composeVideoBackends(): ComposedMultiBackend | undefined {
  if (!instanceSource) { return undefined; }
  const active = instanceSource();
  if (!active.some((instance,) => instance.type === "llama-swap" || instance.type === "llama-cpp")) {
    return undefined;
  }

  return buildMultiBackendCoordinator(active,);
}
