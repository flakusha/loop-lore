// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * provider-tos.ts — static per-flavor provider ToS metadata
 * (TASK-harness-provider-tos-usage-class-matrix).
 *
 * Maps each `HARNESS_FLAVORS` entry to a usage-class union plus a provider
 * ToS note, distinguishing subscription-backed profiles (a provider
 * subscription account driven for RPG/other non-chat functionality — the ToS
 * grayzone) from local and api profiles (local model runners and direct BYOK
 * API access — NOT limited by ToS by default and must stay ungated).
 *
 * Metadata only: the matrix informs the admin UI and future dispatch-guard
 * refinements but gates nothing by itself. Static, in code — never config,
 * never DB. The note TEXT lives in the locale files under the returned
 * `noteKey`, because the admin panel renders every string through i18n (the
 * locale-parity test enforces the harness.* namespace); the key, the usage
 * classes and the subscription flag are the in-code source of truth.
 */

import { type HarnessFlavor, } from "../../config/schema/harness";
import {
  buildProviderTosApplicability,
  deriveTosRestriction,
  type ProviderTosApplicability,
  type TosEntitlement,
  type TosRestriction,
  UNKNOWN_FLAVOR_APPLICABILITY,
} from "./provider-tos-matrix";

export {
  deriveTosRestriction,
  type ProviderTosApplicability,
  TOS_ENTITLEMENTS,
  TOS_MATRIX_VERSION,
  TOS_RESTRICTIONS,
  type TosConfidence,
  type TosEntitlement,
  type TosProvenance,
  type TosRestriction,
  type TosSourceKind,
  type TosVerdict,
  type UseApplicability,
} from "./provider-tos-matrix";

/** How a harness profile is billed/governed, as a closed runtime union. */
export const HARNESS_USAGE_CLASSES = ["subscription-backed", "local", "api",] as const;

/** One usage class: `subscription-backed`, `local`, or `api`. */
export type HarnessUsageClass = (typeof HARNESS_USAGE_CLASSES)[number];

/** Legacy restriction names live in `provider-tos-matrix.ts` and are re-exported above. */

/**
 * How a profile/instance proves its entitlement. `api-key`/`byok` prove an
 * unrestricted API entitlement; `local` proves a self-hosted endpoint;
 * subscription sign-ins (incl. OAuth) are coding-plan restricted. Any other
 * value — including undefined, i.e. auth mode NOT provable from the profile
 * (AcpProfileConfig carries no auth-mode field; credentials ride argv and
 * are never read) — fails closed to the flavor default below.
 */
export type TosAuthMode = "api-key" | "byok" | "local" | "subscription" | "subscription-signin" | (string & {});

/** Provider ToS metadata for one harness flavor. */
export interface HarnessProviderTosInfo {
  /** Usage classes this flavor's profiles can run under. Never empty. */
  usageClasses: readonly HarnessUsageClass[];
  /**
   * True when the flavor can drive a provider SUBSCRIPTION (the ToS
   * grayzone): enabling such a profile requires explicit acknowledgement.
   */
  subscriptionBacked: boolean;
  /** Locale key (`harness.tos.note.*`) of the provider ToS note text. */
  noteKey: string;
}

/**
 * Flavor assumed when a profile omits `harness`. Mirrors
 * `DEFAULT_HARNESS_FLAVOR` from flavor-factories (not imported: this module
 * must stay a leaf that wire decoration can use without dragging the adapter
 * graph in); the provider-tos test cross-checks the two constants.
 */
const DEFAULT_FLAVOR: HarnessFlavor = "omp";

/**
 * Flavor → provider ToS metadata. Exhaustive over `HarnessFlavor`: adding a
 * flavor without metadata here is a compile error, and the unit test asserts
 * the runtime list cannot drift either.
 */
export const HARNESS_PROVIDER_TOS: Record<HarnessFlavor, HarnessProviderTosInfo> = {
  omp: {
    usageClasses: ["api", "local",],
    subscriptionBacked: false,
    noteKey: "harness.tos.note.omp",
  },
  opencode: {
    usageClasses: ["api", "local",],
    subscriptionBacked: false,
    noteKey: "harness.tos.note.opencode",
  },
  codex: {
    usageClasses: ["subscription-backed", "api",],
    subscriptionBacked: true,
    noteKey: "harness.tos.note.codex",
  },
  "claude-code": {
    usageClasses: ["subscription-backed", "api",],
    subscriptionBacked: true,
    noteKey: "harness.tos.note.claude-code",
  },
  // [INFERENCE confirmed against upstream docs] hermes runs on the operator's
  // own provider credentials configured inside Hermes itself (`hermes model`,
  // `~/.hermes/.env`; the ACP adapter has no auth store of its own —
  // https://hermes-agent.nousresearch.com/docs/developer-guide/acp-internals,
  // "Provider/auth behavior"). No subscription-backed hosted tier is
  // documented, so it mirrors omp/opencode: api + local, ungated.
  hermes: {
    usageClasses: ["api", "local",],
    subscriptionBacked: false,
    noteKey: "harness.tos.note.hermes",
  },
  // [INFERENCE confirmed against upstream docs] openclaw acts as a Gateway-
  // backed ACP bridge; provider credentials live on the Gateway/host
  // (https://docs.openclaw.ai/cli/acp). No subscription-backed tier is
  // documented, so it mirrors omp/opencode: api + local, ungated.
  openclaw: {
    usageClasses: ["api", "local",],
    subscriptionBacked: false,
    noteKey: "harness.tos.note.openclaw",
  },
  // Antigravity signs in with a Google account and Google collects
  // interaction data (opt-out in settings); driving a signed-in account as a
  // loop-lore provider is the same subscription-backed grayzone as codex, so
  // it gates on acknowledgement like codex/claude-code.
  antigravity: {
    usageClasses: ["subscription-backed", "api",],
    subscriptionBacked: true,
    noteKey: "harness.tos.note.antigravity",
  },
  // Gemini CLI consumer entitlement (Login with Google / Code Assist for
  // individuals) is DEAD since 2026-06-18: a consumer profile classifies
  // restricted (health gate excludes it anyway); only a proven API-key
  // mode flips it unrestricted via providerTosRestriction.
  "gemini-cli": {
    usageClasses: ["api", "local",],
    subscriptionBacked: false,
    noteKey: "harness.tos.note.gemini-cli",
  },
  cline: {
    usageClasses: ["api", "local",],
    subscriptionBacked: false,
    noteKey: "harness.tos.note.cline",
  },
  // Cursor subscription explicitly bans automated access / billing
  // circumvention (ToS research §2): subscription mode is restricted;
  // BYOK (proven api-key/byok auth) is unrestricted. The flavor-level
  // `subscriptionBacked` flag stays false — the PROGRAMMING ack gate is
  // unchanged; only the non-programming restriction closes the under-gate.
  cursor: {
    usageClasses: ["api", "local",],
    subscriptionBacked: false,
    noteKey: "harness.tos.note.cursor",
  },
  goose: {
    usageClasses: ["api", "local",],
    subscriptionBacked: false,
    noteKey: "harness.tos.note.goose",
  },
  kiro: {
    usageClasses: ["api", "local",],
    subscriptionBacked: false,
    noteKey: "harness.tos.note.kiro",
  },
};

/**
 * Flavors whose unproven auth mode has always mirrored a subscription
 * entitlement (their legacy default restriction was `coding-plan-restricted`).
 */
const RESTRICTED_DEFAULT_FLAVORS: readonly HarnessFlavor[] = [
  "codex",
  "claude-code",
  "antigravity",
  "gemini-cli",
  "cursor",
];

/**
 * Flavor x entitlement ToS applicability. The legacy `TosRestriction` is
 * DERIVED from these rows (`deriveTosRestriction`), never stored separately.
 */
export const HARNESS_PROVIDER_TOS_APPLICABILITY: Record<
  HarnessFlavor,
  Record<TosEntitlement, ProviderTosApplicability>
> = buildProviderTosApplicability(HARNESS_PROVIDER_TOS, {
  restrictedDefault: RESTRICTED_DEFAULT_FLAVORS,
  deadConsumerEffectiveFrom: { "gemini-cli": "2026-06-18", },
  sourceUrls: {
    hermes: "https://hermes-agent.nousresearch.com/docs/developer-guide/acp-internals",
    openclaw: "https://docs.openclaw.ai/cli/acp",
  },
},);

/**
 * Resolve the ToS metadata for a profile's `harness` flavor.
 * @param flavor - the profile's `harness` value, when set
 * @returns the static metadata for the (defaulted) flavor.
 * @throws {Error} When no metadata ships for the flavor (config validation
 * rejects unknown flavors at load; this guards direct callers).
 */
export function providerTosInfo(flavor?: string,): HarnessProviderTosInfo {
  const key = (flavor ?? DEFAULT_FLAVOR) as HarnessFlavor;
  const info = HARNESS_PROVIDER_TOS[key];
  if (!info) {
    throw new Error(`no provider ToS metadata for harness flavor "${flavor}"`,);
  }

  return info;
}

/**
 * Whether a profile's flavor is ToS-gated (can drive a provider
 * subscription). Fail-closed: a flavor with no matrix entry — impossible
 * through config validation, but reachable from hand-built configs — is
 * treated as GATED, never auto-allowed
 * (BUG-tos-dispatch-guard-denies-local-api-profiles-that-the-bindin).
 * @param flavor - the profile's `harness` value, when set
 * @returns true when dispatch requires a ToS greyzone acknowledgement.
 */
export function providerTosGated(flavor?: string,): boolean {
  try {
    return providerTosInfo(flavor,).subscriptionBacked;
  } catch {
    return true;
  }
}

/**
 * Entitlement proven by an auth mode. `api-key`/`byok` prove API access,
 * `local` proves a self-hosted endpoint, subscription sign-ins (incl. OAuth)
 * are subscription entitlements; anything else (including absent) is
 * unprovable and resolves to `unknown`.
 * @param authMode - proven auth mode, when the caller can prove one
 * @returns the entitlement axis value.
 */
export function entitlementForAuthMode(authMode?: TosAuthMode,): TosEntitlement {
  const mode = authMode?.trim().toLowerCase();
  if (mode === "api-key" || mode === "apikey" || mode === "api_key" || mode === "byok") { return "api"; }
  if (mode === "local") { return "local"; }
  if (
    mode === "subscription" || mode === "subscription-signin" || mode === "oauth" ||
    mode === "sign-in" || mode === "signin" || mode === "chatgpt-signin"
  ) { return "subscription"; }

  return "unknown";
}

/**
 * Resolve one flavor x entitlement applicability row. Fail-closed: an
 * unknown flavor resolves to a restricted, never-auto-allowed row instead of
 * throwing (parity with the old `providerTosRestriction` catch).
 * @param flavor - the profile harness value, when set
 * @param entitlement - provisioned entitlement axis
 * @returns the applicability row.
 */
export function providerTosApplicability(
  flavor?: string,
  entitlement: TosEntitlement = "unknown",
): ProviderTosApplicability {
  const key = (flavor ?? DEFAULT_FLAVOR) as HarnessFlavor;
  return Object.hasOwn(HARNESS_PROVIDER_TOS_APPLICABILITY, key,)
    ? HARNESS_PROVIDER_TOS_APPLICABILITY[key][entitlement]
    : UNKNOWN_FLAVOR_APPLICABILITY;
}

/**
 * Resolve the NON-programming entitlement restriction for a flavor x
 * auth-mode pair, DERIVED from the applicability matrix. Unknown flavor and
 * unprovable auth mode stay fail-closed exactly as before; a proven
 * api-key/byok mode is `unrestricted-api`, a proven local mode is `local`.
 * This resolves the non-programming axis ONLY; `providerTosGated`
 * (programming ack) is unchanged.
 * @param flavor - the profile harness value, when set
 * @param authMode - proven auth mode, when the caller can prove one
 * @returns the entitlement restriction for non-programming pools.
 */
export function providerTosRestriction(flavor?: string, authMode?: TosAuthMode,): TosRestriction {
  return deriveTosRestriction(providerTosApplicability(flavor, entitlementForAuthMode(authMode,),),);
}

/**
 * Locale key for the processing-region caveat. loop-lore ships no per-provider
 * region claim: the provider terms and the configured endpoint govern where a
 * prompt is processed, so the admin view links the row source instead of
 * asserting a region.
 */
export const PROVIDER_TOS_REGION_NOTE_KEY = "harness.tos.dataUse.regionNote";

/** Read-only prompt data-use metadata for the admin view (never gates). */
export type ProviderTosDataUseView = {
  promptTraining: ProviderTosApplicability["dataUse"]["promptTraining"];
  retention: string | null;
  regionNoteKey: string;
  effectiveFrom: string | null;
  checkedAt: string;
  sourceUrl: string | null;
  confidence: ProviderTosApplicability["dataUse"]["provenance"]["confidence"];
  sourceKind: ProviderTosApplicability["dataUse"]["provenance"]["sourceKind"];
};

/**
 * Prompt data-use metadata for one flavor x auth mode. Display-only: callers
 * must not route on it, and an `unknown` classification stays `unknown`.
 * @param flavor - profile harness flavor, when set
 * @param authMode - proven auth mode, when the caller can prove one
 * @returns the read-only metadata the admin panel renders
 */
export function providerTosDataUse(flavor?: string, authMode?: TosAuthMode,): ProviderTosDataUseView {
  const dataUse = providerTosApplicability(flavor, entitlementForAuthMode(authMode,),).dataUse;
  return {
    promptTraining: dataUse.promptTraining,
    retention: dataUse.retention ?? null,
    regionNoteKey: PROVIDER_TOS_REGION_NOTE_KEY,
    effectiveFrom: dataUse.provenance.effectiveFrom ?? null,
    checkedAt: dataUse.provenance.checkedAt,
    sourceUrl: dataUse.provenance.sourceUrl ?? null,
    confidence: dataUse.provenance.confidence,
    sourceKind: dataUse.provenance.sourceKind,
  };
}
