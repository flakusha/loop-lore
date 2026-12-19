// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Profile admission predicates — capability cover, profile pinning and the
 * ToS acknowledgement guard. Split from `profile-selector.ts` (size gate):
 * pure admission rules live here, orchestration stays in the selector.
 */
import type { AcpProfileConfig, HarnessCapability, } from "../../config/schema/harness";
import { type HarnessAdminSettingsView, readFreeTierTosAck, } from "./admin-settings";
import { evaluateFreeTierTos, FREE_TIER_TOS_VERSION, } from "./free-tier-tos";
import type { ProfileRegistry, } from "./profile-registry";
import type { TurnRequirement, } from "./profile-selector";
import { providerTosGated, } from "./provider-tos";

/**
 * The profiles this requirement may run on: the pinned one (the isolation
 * gate's allowlist) or every configured profile.
 * @param registry - probed profile registry
 * @param requirement - what the turn needs
 * @returns the profile names to consider.
 */
export function pinnedTo(registry: ProfileRegistry, requirement: TurnRequirement,): string[] {
  const names = registry.names();
  return requirement.profile === undefined
    ? names
    : names.filter((name,) => name === requirement.profile);
}

/**
 * Whether admission for this profile requires a ToS greyzone
 * acknowledgement and none is in force. Acknowledgement source: the
 * effective admin-settings view (override acks win); a profile absent
 * from the seeded view falls back to its file flag — last-known-good,
 * never an implicit true (no-downgrade AC).
 * @param cfg - the profile's file config
 * @param effective - the effective admin-settings view, or null while the
 *   store is unseeded (file-config fallback)
 * @returns true when the profile must be denied with `tos_unacknowledged`.
 */
export function tosDenied(cfg: AcpProfileConfig, effective: HarnessAdminSettingsView | null,): boolean {
  const viewProfile = effective?.profiles.find((p,) => p.name === cfg.name);
  const acknowledged = viewProfile?.tosGrayzoneAcknowledged ?? cfg.tosGrayzoneAcknowledged === true;
  return providerTosGated(cfg.harness,) && !acknowledged;
}

/**
 * Whether a free id lacks an ack for its exact flavor/model/version. Paid and
 * unknown ids keep today's behavior; the ack comes from the keyed admin store,
 * so a wrong-version/flavor/model key reads as missing and fails closed.
 * @param input - the candidate's flavor, model and live free fact
 * @returns true when the profile must be denied with `free_tier_unacknowledged`.
 */
export function freeTierTosDenied(input: {
  flavor: string;
  model: string;
  free: boolean | null;
},): boolean {
  const ack = readFreeTierTosAck({ ...input, version: FREE_TIER_TOS_VERSION, },);
  return !evaluateFreeTierTos({ ...input, version: FREE_TIER_TOS_VERSION, ack, },).admitted;
}

/**
 * Whether the tier's capabilities cover the requirement.
 * @param have - tier capabilities
 * @param need - required capabilities
 * @returns true when every required capability is present.
 */
export function covers(have: HarnessCapability[] | undefined, need: HarnessCapability[],): boolean {
  return need.every((c,) => have?.includes(c,) ?? false);
}
