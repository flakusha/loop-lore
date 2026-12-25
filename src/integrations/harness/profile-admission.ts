// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Profile admission predicates — capability cover, profile pinning and the
 * ToS acknowledgement guard. Split from `profile-selector.ts` (size gate):
 * pure admission rules live here, orchestration stays in the selector.
 */
import type { AcpProfileConfig, HarnessCapability, } from "../../config/schema/harness";
import {
  getNonprogrammingTosAcks,
  type HarnessAdminSettingsView,
  readFreeTierTosAck,
} from "./admin-settings";
import { LEGACY_NONPROGRAMMING_USES, resolveAckedUse, } from "./admin-settings-validation";
import { evaluateFreeTierTos, FREE_TIER_TOS_VERSION, } from "./free-tier-tos";
import type { ProfileRegistry, } from "./profile-registry";
import type { TurnRequirement, } from "./profile-selector";
import {
  entitlementForAuthMode,
  providerTosApplicability,
  providerTosGated,
  providerTosRestriction,
  type TosAuthMode,
} from "./provider-tos";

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

/** Denial code prefix for non-programming pools (mirror of `tos_unacknowledged`). */
export const NONPROGRAMMING_TOS_UNACKNOWLEDGED = "tos_nonprogramming_unacknowledged";

/** Denial code prefix for an explicitly denied use: never ackable. */
export const TOS_USE_DENIED = "tos_use_denied";

// Per-use ack keys and the legacy mapping live in
// ./admin-settings-validation.ts (leaf, no store import); re-exported here so
// pool and frontend keep one import site.
export {
  type AckedUsesFor,
  ackedUsesFromMap,
  LEGACY_NONPROGRAMMING_USES,
  legacyAckedUses,
} from "./admin-settings-validation";

/**
 * Whether this profile is denied from NON-programming surfaces (chat /
 * RPG / general / aux pools) for ToS reasons: its flavor x auth-mode
 * entitlement is `coding-plan-restricted` and some `unknown` non-programming
 * use has no per-use acknowledgement for THIS profile. The effective view
 * wins (explicit false revokes); an unseeded view falls back to the stored
 * ack map; never an implicit true. `allowed` uses need no ack and `denied`
 * uses are never ackable. `unrestricted-api`/`local` profiles are never
 * denied here.
 * @param cfg - the profile file config
 * @param effective - the effective admin-settings view, or null (file/store fallback)
 * @param authMode - proven auth mode, when the caller can prove one
 * @returns true when denied with `tos_nonprogramming_unacknowledged:<profile>`.
 */
export function nonprogrammingTosDenied(
  cfg: AcpProfileConfig,
  effective: HarnessAdminSettingsView | null,
  authMode?: TosAuthMode,
): boolean {
  const mode = authMode ?? cfg.authMode;
  if (providerTosRestriction(cfg.harness, mode,) !== "coding-plan-restricted") { return false; }
  // Per-use, never the summary: a summary could read true while one required
  // use is unacked.
  const uses = effective?.profiles.find((p,) => p.name === cfg.name)?.tosUses;
  if (uses !== undefined && uses.length > 0) {
    return uses.some((u,) => LEGACY_NONPROGRAMMING_USES.includes(u.use,) && u.verdict === "unknown" && !u.acknowledged);
  }

  const acks = getNonprogrammingTosAcks();
  const row = providerTosApplicability(cfg.harness, entitlementForAuthMode(mode,),);
  return LEGACY_NONPROGRAMMING_USES.some((use,) =>
    row.uses[use].verdict === "unknown" && !resolveAckedUse(acks, cfg.name, use,)
  );
}

/**
 * The named denial code for a non-programming pool exclusion, or null when
 * admitted. Slices 5-6 pool builders surface this verbatim in pool errors.
 * @param cfg - the profile file config
 * @param effective - the effective admin-settings view, or null
 * @param authMode - proven auth mode, when the caller can prove one
 * @returns `tos_nonprogramming_unacknowledged:<profile>` or null.
 */
export function nonprogrammingTosDenialCode(
  cfg: AcpProfileConfig,
  effective: HarnessAdminSettingsView | null,
  authMode?: TosAuthMode,
): string | null {
  return nonprogrammingTosDenied(cfg, effective, authMode,)
    ? `${NONPROGRAMMING_TOS_UNACKNOWLEDGED}:${cfg.name}`
    : null;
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
