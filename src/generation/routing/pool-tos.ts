// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Config, } from "../../config/schema";
import {
  type AckedUsesFor,
  ackedUsesFromMap,
  LEGACY_NONPROGRAMMING_USES,
  NONPROGRAMMING_TOS_UNACKNOWLEDGED,
  TOS_USE_DENIED,
} from "../../integrations/harness/profile-admission";
import {
  entitlementForAuthMode,
  providerTosApplicability,
  providerTosInfo,
  providerTosRestriction,
  type TosRestriction,
  type UseApplicability,
} from "../../integrations/harness/provider-tos";
import { type TaskType, type TosUseClass, usesForTaskType, } from "./task-signal";

/** Surface class for the ToS pool rule. */
export type SurfaceClass = "programming" | "non-programming";

/**
 * Map a task type to its surface class: `non-programming` iff any default
 * ToS use is not `coding`. This preserves the historical split (chat,
 * auto-gen and AUX gated; harness, embeddings and rerank no-op) while the
 * use taxonomy becomes the single source.
 * @param taskType - caller-declared task class
 * @returns the surface class
 */
export function surfaceClass(taskType: TaskType,): SurfaceClass {
  return usesForTaskType(taskType,).every((use,) => use === "coding") ? "programming" : "non-programming";
}

/** True when the task type serves a non-programming surface. */
export function isNonProgrammingSurface(taskType: TaskType,): boolean {
  return surfaceClass(taskType,) === "non-programming";
}

export function findInstanceConfig(name: string, cfg?: Config,) {
  const providers = cfg?.generation?.providers;
  return providers?.openaiCompatible?.find((i,) => i.name === name) ??
    (providers?.anthropic?.name === name ? providers.anthropic : undefined) ??
    (providers?.ollamaNative?.name === name ? providers.ollamaNative : undefined);
}

/**
 * Instance `tokensPerDay` cap for one registry name, or undefined when
 * the instance is unconfigured or sets no cap (no cap = quota-only).
 * @param name - registry provider/instance name
 * @param cfg - server config, when available
 * @returns the rolling 24h token cap, when configured
 */
export function instanceTokensPerDay(name: string, cfg?: Config,): number | undefined {
  return findInstanceConfig(name, cfg,)?.tokensPerDay;
}

function isLocalUrl(baseUrl: string | undefined,): boolean {
  if (!baseUrl) { return false; }
  try {
    const host = new URL(baseUrl,).hostname.toLowerCase();
    return host === "localhost" || host === "::1" || host === "0.0.0.0" ||
      host.startsWith("127.",) || host.endsWith(".local",) || !host.includes(".",);
  } catch {
    return false;
  }
}

/**
 * Proven entitlement restriction for one registry provider name, or
 * `undefined` when the name is not a known harness flavor and no instance
 * config proves an auth mode (admitted — see module doc).
 * @param name - registry provider/instance name
 * @param cfg - server config, when available
 * @returns the restriction, or undefined for unclassifiable endpoint names
 */
export function instanceRestriction(name: string, cfg?: Config,): TosRestriction | undefined {
  if (cfg?.generation?.providers?.ollamaNative?.name === name) { return "local"; }
  const instance = findInstanceConfig(name, cfg,);

  if (instance) {
    if (isLocalUrl(instance.baseUrl,)) { return "local"; }
    // Subscription-auth instance (authMode marker, or a subscription
    // credential env ref): coding-plan-restricted fail-closed, same proof
    // point as harness profiles. BYO subscription turns still dispatch when
    // pinned/acknowledged and debit the per-user pool via poolScopeFor.
    const mode = instance.authMode ?? (instance.subscriptionCredentialEnv ? "subscription" : undefined);
    if (mode === "subscription" || mode === "subscription-signin") { return "coding-plan-restricted"; }
    return "unrestricted-api";
  }

  const profile = cfg?.harness?.acp?.profiles?.find((p,) => p.name === name);
  if (profile) { return providerTosRestriction(profile.harness, profile.authMode,); }
  try {
    // Known harness flavor: its matrix default. Unknown endpoint names stay
    // unclassifiable (admitted), as before the matrix refactor.
    providerTosInfo(name,);
    return providerTosRestriction(name,);
  } catch {
    return undefined;
  }
}

/**
 * Entitlement and per-use applicability for one registry provider/instance/
 * profile name: the same resolution the pool gate uses, exposed for the
 * picker endpoint. Never returns baseUrl, command or credential material.
 * @param name - registry provider/instance/profile name
 * @param cfg - server config, when available
 * @returns the resolved applicability row (fail-closed for unknown flavors)
 */
export function instanceTosApplicability(
  name: string,
  cfg?: Config,
): Pick<ReturnType<typeof providerTosApplicability>, "entitlement" | "matrixVersion" | "uses"> {
  const profile = cfg?.harness?.acp?.profiles?.find((p,) => p.name === name);
  const instance = findInstanceConfig(name, cfg,);
  const authMode = profile?.authMode ?? instance?.authMode ??
    (instance?.subscriptionCredentialEnv ? "subscription" : undefined);

  const local = (instance !== undefined && isLocalUrl(instance.baseUrl,)) ||
    cfg?.generation?.providers?.ollamaNative?.name === name ||
    authMode === "local";

  const row = providerTosApplicability(profile?.harness ?? name, local ? "local" : entitlementForAuthMode(authMode,),);
  return { entitlement: row.entitlement, matrixVersion: row.matrixVersion, uses: row.uses, };
}

/**
 * Per-use applicability for a candidate the legacy restriction gates, or
 * null when it is not gated at all (api/local entitlement).
 * @param name - registry provider/instance/profile name
 * @param cfg - server config, when available
 * @returns the use table, or null when the candidate is not ToS-gated
 */
function gatedUseApplicability(
  name: string,
  cfg: Config | undefined,
): Record<TosUseClass, UseApplicability> | null {
  if (instanceRestriction(name, cfg,) !== "coding-plan-restricted") { return null; }
  return instanceTosApplicability(name, cfg,).uses;
}

/**
 * The named ToS denial for one candidate against the required uses, or null
 * when admitted. A `denied` use is never admitted, ack or not; an `unknown`
 * use needs an ack for that exact use.
 * @param name - candidate name
 * @param cfg - server config, when available
 * @param uses - required use classes
 * @param ackedUses - uses acknowledged in force for this candidate
 * @returns `tos_use_denied:<name>:<use>` / `tos_nonprogramming_unacknowledged:<name>:<use>`, or null
 */
export function useDenialCode(
  name: string,
  cfg: Config | undefined,
  uses: readonly TosUseClass[],
  ackedUses: ReadonlySet<TosUseClass>,
): string | null {
  const applicability = gatedUseApplicability(name, cfg,);
  if (!applicability) { return null; }
  for (const use of uses) {
    const verdict = applicability[use].verdict;
    if (verdict === "denied") { return `${TOS_USE_DENIED}:${name}:${use}`; }
    if (verdict === "unknown" && !ackedUses.has(use,)) {
      return `${NONPROGRAMMING_TOS_UNACKNOWLEDGED}:${name}:${use}`;
    }
  }

  return null;
}

/** Whether this member is excluded from a non-programming pool under the legacy binary ack. */
export function isExcludedFromNonProgramming(
  name: string,
  cfg: Config | undefined,
  acks: Readonly<Record<string, boolean>>,
): boolean {
  return useDenialCode(name, cfg, LEGACY_NONPROGRAMMING_USES, ackedUsesFromMap(acks, name,),) !== null;
}

/**
 * Throw the named hard-block error when a PINNED provider is not admissible
 * for the required uses: an explicitly denied use is never admitted, and an
 * unknown use needs an ack for that exact use. Pinned is never substituted.
 * @param name - pinned provider/profile name
 * @param cfg - server config, when available
 * @param acks - legacy admin non-programming ack map (profile/instance name → bool)
 * @param uses - required use classes; defaults to the legacy non-programming set
 * @param ackedUsesFor - per-use ack resolver; defaults to the legacy binary ack mapping
 * @throws {Error} named hard-block error when the pinned provider is denied
 */
export function assertPinnedAdmissible(
  name: string,
  cfg: Config | undefined,
  acks: Readonly<Record<string, boolean>>,
  uses: readonly TosUseClass[] = LEGACY_NONPROGRAMMING_USES,
  ackedUsesFor: AckedUsesFor = (acked,) => ackedUsesFromMap(acks, acked,),
): void {
  const code = useDenialCode(name, cfg, uses, ackedUsesFor(name,),);
  if (!code) { return; }
  const use = code.slice(code.lastIndexOf(":",) + 1,);
  const detail = code.startsWith(`${TOS_USE_DENIED}:`,)
    ? `is explicitly denied the "${use}" use by provider terms; no acknowledgement can admit it`
    : `requires an admin acknowledgement for the "${use}" use and none is in force`;

  throw new Error(
    `${code}: pinned provider "${name}" ${detail}; disabled by instance policy — ` +
      `ask an admin or switch to Auto`,
  );
}
