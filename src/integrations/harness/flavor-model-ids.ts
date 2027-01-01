// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * flavor-model-ids.ts — pure explicit-model admission for harness flavors.
 *
 * An explicit `provider/id` reaches a harness only if that harness advertised
 * it on its live ACP session. The advertised ids come from the adapter's
 * `enumerateModels()` and are already core-facing (codex presets are prefixed,
 * hermes colons become slashes, openclaw has no surface). No vendor or free-id
 * list belongs here; unknown flavors, empty listings and enumeration failures
 * all fail closed at the caller.
 */

import { HARNESS_FLAVORS, } from "../../config/schema/harness";

/** Why an explicit model was denied. */
export type ModelForFlavorReason =
  | "model_not_advertised"
  | "model_surface_unavailable"
  | "flavor_unsupported";

/** Discriminated verdict for one (flavor, explicit model, advertised ids) tuple. */
export type ModelForFlavorVerdict =
  | { ok: true }
  | { ok: false; reason: ModelForFlavorReason };

/**
 * Validate an explicit model id against the target flavor's live advertisement.
 * @param flavor - profile flavor; `undefined` means the default `omp` flavor
 * @param requestedModel - the explicit `provider/id`
 * @param advertisedIds - ids from the already-open adapter, or null when
 *   enumeration failed
 * @returns an ok verdict, or the reason the model must be denied
 */
export function validateModelForFlavor(
  flavor: string | undefined,
  requestedModel: string,
  advertisedIds: readonly string[] | null,
): ModelForFlavorVerdict {
  const resolved = flavor ?? "omp";
  if (!(HARNESS_FLAVORS as readonly string[]).includes(resolved,)) {
    return { ok: false, reason: "flavor_unsupported", };
  }

  if (resolved === "openclaw") {
    return { ok: false, reason: "model_surface_unavailable", };
  }

  if (advertisedIds === null || !advertisedIds.includes(requestedModel,)) {
    return { ok: false, reason: "model_not_advertised", };
  }

  return { ok: true, };
}
