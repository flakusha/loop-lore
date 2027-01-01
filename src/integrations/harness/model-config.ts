// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Model-id configuration queries over the file-layer harness config.
 * Admissions (capability, ToS, ledger, breaker, cost) live in
 * `ProfileSelector.walk`; this only answers "is this model configured".
 */
import { getHarnessAdminFileConfig, } from "./admin-settings";

/**
 * Whether a model id is configured on a profile'"'"s tiers (any profile when
 * `profile` is omitted or `default`). Configuration only — capability, ToS,
 * ledger, breaker and cost admission still happen in `ProfileSelector.walk`.
 * @param model - the requested `provider/id`
 * @param profile - optional profile name to restrict the check
 * @returns true when the id is admin-configured in that scope
 */
export function isConfiguredHarnessModel(model: string, profile?: string,): boolean {
  return getHarnessAdminFileConfig().profiles.some((p,) =>
    (profile === undefined || profile === "default" || p.name === profile) &&
    Object.values(p.tiers,).some((tier,) => tier.model === model)
  );
}
