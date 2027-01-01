// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * flavor-factories.ts — the flavor → adapter-factory map.
 *
 * Turns a `harness.acp.profiles[]` entry's `harness` flavor into the
 * {@link HarnessAdapterFactory} that ProfileRegistry consumes. The composition
 * root lives in `src/integrations/harness/runtime.ts` and boots from
 * `src/server/start.ts`; this module stays the ONE flavor → factory map, so
 * new flavors register here and callers resolve via {@link resolveAdapterFactory}.
 */

import { type HarnessAcpConfig, type HarnessFlavor, } from "../../config/schema/harness";
import { type HarnessAdapterFactory, type HarnessQuotaSurface, } from "./adapter-types";
import { createAntigravityAdapter, } from "./antigravity";
import { createClaudeCodeAdapter, } from "./claude-code";
import { createClineAdapter, } from "./cline";
import { createCodexAdapter, } from "./codex";
import { createCursorAdapter, } from "./cursor";
import { createGeminiCliAdapter, } from "./gemini-cli";
import { createGooseAdapter, } from "./goose";
import { createHermesAdapter, } from "./hermes";
import { createKiroAdapter, } from "./kiro";
import { createOmpAdapter, } from "./omp";
import { createOpenClawAdapter, } from "./openclaw";
import { createOpenCodeAdapter, } from "./opencode";

/** Flavor assumed when a profile omits `harness` (back-compat with pre-flavor configs). */
export const DEFAULT_HARNESS_FLAVOR: HarnessFlavor = "omp";

// Operator request (2026-12-07): gemini-cli, cline, cursor, goose and kiro are now explicitly requested flavors; they register in both maps below.
/** Flavor → factory. `omp` is the reference adapter; new flavors register here. */
export const HARNESS_ADAPTER_FACTORIES: Record<HarnessFlavor, HarnessAdapterFactory> = {
  omp: createOmpAdapter,
  opencode: createOpenCodeAdapter,
  codex: createCodexAdapter,
  "claude-code": createClaudeCodeAdapter,
  hermes: createHermesAdapter,
  openclaw: createOpenClawAdapter,
  antigravity: createAntigravityAdapter,
  "gemini-cli": createGeminiCliAdapter,
  cline: createClineAdapter,
  cursor: createCursorAdapter,
  goose: createGooseAdapter,
  kiro: createKiroAdapter,
};

/**
 * Flavor → provider-quota wire surface, mirroring each adapter's own
 * `quotaSurface` declaration. Statically knowable per flavor (omp's
 * `_omp/usage` ext is an omp wire fact), so the usage view can render a
 * surface for a configured-but-never-probed profile; a live connection's
 * own declaration always wins over this fallback.
 */
export const FLAVOR_QUOTA_SURFACES: Record<HarnessFlavor, HarnessQuotaSurface> = {
  omp: "omp-ext",
  opencode: "none",
  codex: "none",
  "claude-code": "none",
  hermes: "none",
  openclaw: "none",
  antigravity: "none",
  "gemini-cli": "none",
  cline: "none",
  cursor: "none",
  goose: "none",
  kiro: "none",
};
/**
 * Resolve the adapter factory for a profile's `harness` flavor.
 * @param flavor - the profile's `harness` value, when set
 * @returns the factory to inject into ProfileRegistry.
 * @throws {Error} when no adapter ships for the flavor (config validation rejects unknown flavors at load; this guards direct callers).
 */
export function resolveAdapterFactory(flavor?: string,): HarnessAdapterFactory {
  const key = (flavor ?? DEFAULT_HARNESS_FLAVOR) as HarnessFlavor;
  const factory = HARNESS_ADAPTER_FACTORIES[key];
  if (!factory) {
    throw new Error(`no ACP adapter factory for harness flavor "${flavor}"`,);
  }

  return factory;
}

/**
 * Build the production adapter factory: resolves each profile's own
 * `harness` flavor through resolveAdapterFactory, so a mixed profile list
 * gets the right adapter per profile. Exported for tests (adapter
 * constructors are lazy — no spawn until the first adapter call).
 * @param acp - the profiles to resolve flavors against
 * @returns the flavor-dispatching factory.
 */
export function harnessAdapterFactoryFor(acp: HarnessAcpConfig,): HarnessAdapterFactory {
  // eslint-disable-next-line local/options-object-params -- must match HarnessAdapterFactory (profile, command, options) signature
  return (profile, command, options,) => {
    const configured = acp.profiles.find((p,) => p.name === profile);
    if (!configured) {
      throw new Error(`no harness profile named "${profile}" — adapter factory cannot resolve its flavor`,);
    }

    return resolveAdapterFactory(configured.harness,)(profile, command, options,);
  };
}
