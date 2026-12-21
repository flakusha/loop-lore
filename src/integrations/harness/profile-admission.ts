// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Profile admission predicates — capability cover, profile pinning and the
 * ToS acknowledgement guard. Split from `profile-selector.ts` (size gate):
 * pure admission rules live here, orchestration stays in the selector.
 */
import type { AcpProfileConfig, HarnessCapability, } from "../../config/schema/harness";
import type { TosUseClass, } from "../../generation/routing/task-signal";
import {
  getNonprogrammingTosAcks,
  type HarnessAdminSettingsView,
  readFreeTierTosAck,
} from "./admin-settings";
import { evaluateFreeTierTos, FREE_TIER_TOS_VERSION, } from "./free-tier-tos";
import type { ProfileRegistry, } from "./profile-registry";
import type { TurnRequirement, } from "./profile-selector";
import { providerTosGated, providerTosRestriction, type TosAuthMode, } from "./provider-tos";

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

/**
 * Use classes a legacy binary non-programming ack covers: every
 * non-programming use except image generation. Interim resolver for Slice 2
 * (the per-use ack store in Slice 3 replaces it); `coding` is never covered.
 */
export const LEGACY_NONPROGRAMMING_USES: readonly TosUseClass[] = [
  "chat",
  "roleplay",
  "assistant",
  "background-aux",
  "agentic-tool-use",
];

/** Per-use ack resolver seam; Slice 3 swaps the legacy mapping for the composite store. */
export type AckedUsesFor = (name: string,) => ReadonlySet<TosUseClass>;

const NO_ACKED_USES: ReadonlySet<TosUseClass> = new Set();

/**
 * Map the legacy binary non-programming ack onto the uses it covers.
 * @param acks - legacy ack map (profile/instance name -> acknowledged)
 * @param name - profile/instance name
 * @returns the covered use classes (empty when unacknowledged)
 */
export function legacyAckedUses(acks: Readonly<Record<string, boolean>>, name: string,): ReadonlySet<TosUseClass> {
  return acks[name] === true ? new Set(LEGACY_NONPROGRAMMING_USES,) : NO_ACKED_USES;
}

/**
 * Whether this profile is denied from NON-programming surfaces (chat /
 * RPG / general / aux pools) for ToS reasons: its flavor x auth-mode
 * entitlement is `coding-plan-restricted` and no admin non-programming
 * acknowledgement for THIS profile is in force. The effective view wins
 * (explicit false revokes); an unseeded view falls back to the stored ack
 * map; never an implicit true. `unrestricted-api`/`local` profiles are
 * never denied here.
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
  if (providerTosRestriction(cfg.harness, authMode ?? cfg.authMode,) !== "coding-plan-restricted") { return false; }
  const viewProfile = effective?.profiles.find((p,) => p.name === cfg.name);
  const acknowledged = viewProfile?.nonprogrammingTosAcknowledged ??
    getNonprogrammingTosAcks()[cfg.name] ?? false;

  return !acknowledged;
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
