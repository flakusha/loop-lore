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

/** How a harness profile is billed/governed, as a closed runtime union. */
export const HARNESS_USAGE_CLASSES = ["subscription-backed", "local", "api",] as const;

/** One usage class: `subscription-backed`, `local`, or `api`. */
export type HarnessUsageClass = (typeof HARNESS_USAGE_CLASSES)[number];

/**
 * Entitlement restriction for NON-programming surfaces (chat/RPG/general),
 * keyed flavor × auth-mode — never flavor alone (same vendor, different
 * entitlement): an API-key codex profile is unrestricted while a
 * ChatGPT-sign-in codex profile is restricted.
 */
export const TOS_RESTRICTIONS = ["unrestricted-api", "coding-plan-restricted", "local",] as const;

/** One entitlement restriction: unrestricted API, coding-plan restricted, or local. */
export type TosRestriction = (typeof TOS_RESTRICTIONS)[number];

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
  /**
   * Default non-programming restriction when the auth mode is not proven
   * (see `providerTosRestriction`). Subscription-capable flavors default
   * fail-closed to `coding-plan-restricted`; documented api/local-only
   * generic clients default to `unrestricted-api`.
   */
  restriction: TosRestriction;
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
    restriction: "unrestricted-api",
    noteKey: "harness.tos.note.omp",
  },
  opencode: {
    usageClasses: ["api", "local",],
    subscriptionBacked: false,
    restriction: "unrestricted-api",
    noteKey: "harness.tos.note.opencode",
  },
  codex: {
    usageClasses: ["subscription-backed", "api",],
    subscriptionBacked: true,
    restriction: "coding-plan-restricted",
    noteKey: "harness.tos.note.codex",
  },
  "claude-code": {
    usageClasses: ["subscription-backed", "api",],
    subscriptionBacked: true,
    restriction: "coding-plan-restricted",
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
    restriction: "unrestricted-api",
    noteKey: "harness.tos.note.hermes",
  },
  // [INFERENCE confirmed against upstream docs] openclaw acts as a Gateway-
  // backed ACP bridge; provider credentials live on the Gateway/host
  // (https://docs.openclaw.ai/cli/acp). No subscription-backed tier is
  // documented, so it mirrors omp/opencode: api + local, ungated.
  openclaw: {
    usageClasses: ["api", "local",],
    subscriptionBacked: false,
    restriction: "unrestricted-api",
    noteKey: "harness.tos.note.openclaw",
  },
  // Antigravity signs in with a Google account and Google collects
  // interaction data (opt-out in settings); driving a signed-in account as a
  // loop-lore provider is the same subscription-backed grayzone as codex, so
  // it gates on acknowledgement like codex/claude-code.
  antigravity: {
    usageClasses: ["subscription-backed", "api",],
    subscriptionBacked: true,
    restriction: "coding-plan-restricted",
    noteKey: "harness.tos.note.antigravity",
  },
  // Gemini CLI consumer entitlement (Login with Google / Code Assist for
  // individuals) is DEAD since 2026-06-18: a consumer profile classifies
  // restricted (health gate excludes it anyway); only a proven API-key
  // mode flips it unrestricted via providerTosRestriction.
  "gemini-cli": {
    usageClasses: ["api", "local",],
    subscriptionBacked: false,
    restriction: "coding-plan-restricted",
    noteKey: "harness.tos.note.gemini-cli",
  },
  cline: {
    usageClasses: ["api", "local",],
    subscriptionBacked: false,
    restriction: "unrestricted-api",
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
    restriction: "coding-plan-restricted",
    noteKey: "harness.tos.note.cursor",
  },
  goose: {
    usageClasses: ["api", "local",],
    subscriptionBacked: false,
    restriction: "unrestricted-api",
    noteKey: "harness.tos.note.goose",
  },
  kiro: {
    usageClasses: ["api", "local",],
    subscriptionBacked: false,
    restriction: "unrestricted-api",
    noteKey: "harness.tos.note.kiro",
  },
};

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
 * Resolve the NON-programming entitlement restriction for a flavor x
 * auth-mode pair. Fail-closed: an unknown flavor or an unprovable/unknown
 * auth mode yields the flavor default, `coding-plan-restricted` for every
 * subscription-capable flavor (codex, claude-code, antigravity, gemini-cli
 * consumer, cursor subscription). A proven api-key/byok mode is
 * `unrestricted-api` for any known flavor (fixes the codex+API-key
 * over-gate); a proven local mode is `local`. This resolves the
 * non-programming axis ONLY; `providerTosGated` (programming ack) is
 * unchanged.
 * @param flavor - the profile harness value, when set
 * @param authMode - proven auth mode, when the caller can prove one
 * @returns the entitlement restriction for non-programming pools.
 */
export function providerTosRestriction(flavor?: string, authMode?: TosAuthMode,): TosRestriction {
  let info: HarnessProviderTosInfo;
  try {
    info = providerTosInfo(flavor,);
  } catch {
    return "coding-plan-restricted";
  }

  const mode = authMode?.trim().toLowerCase();
  if (mode === "api-key" || mode === "apikey" || mode === "api_key" || mode === "byok") {
    return "unrestricted-api";
  }

  if (mode === "local") { return "local"; }
  if (
    mode === "subscription" || mode === "subscription-signin" || mode === "oauth" ||
    mode === "sign-in" || mode === "signin" || mode === "chatgpt-signin"
  ) {
    return "coding-plan-restricted";
  }

  return info.restriction;
}
