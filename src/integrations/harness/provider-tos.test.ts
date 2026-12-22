// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Provider ToS matrix tests: the per-flavor mapping must stay complete over
 * HARNESS_FLAVORS, class-valid, and subscription-flag-consistent. Pure —
 * parallel-safe.
 */
import { describe, expect, it, } from "bun:test";
import { HARNESS_FLAVORS, type HarnessFlavor, } from "../../config/schema/harness";
import { DEFAULT_HARNESS_FLAVOR, } from "./flavor-factories";
import {
  deriveTosRestriction,
  entitlementForAuthMode,
  HARNESS_PROVIDER_TOS,
  HARNESS_PROVIDER_TOS_APPLICABILITY,
  HARNESS_USAGE_CLASSES,
  providerTosApplicability,
  providerTosGated,
  providerTosInfo,
  providerTosRestriction,
  TOS_ENTITLEMENTS,
  TOS_MATRIX_VERSION,
  type TosRestriction,
} from "./provider-tos";

describe("HARNESS_PROVIDER_TOS matrix", () => {
  it("keeps the twelve-flavor tuple closed", () => {
    expect(HARNESS_FLAVORS,).toEqual([
      "omp",
      "opencode",
      "codex",
      "claude-code",
      "hermes",
      "openclaw",
      "antigravity",
      "gemini-cli",
      "cline",
      "cursor",
      "goose",
      "kiro",
    ],);
  });

  it("covers every HARNESS_FLAVORS entry", () => {
    for (const flavor of HARNESS_FLAVORS) {
      expect(HARNESS_PROVIDER_TOS[flavor],).toBeDefined();
    }
  });

  it("carries a non-empty, class-valid usage-class list per flavor", () => {
    for (const flavor of HARNESS_FLAVORS) {
      const info = HARNESS_PROVIDER_TOS[flavor];
      expect(info.usageClasses.length,).toBeGreaterThan(0,);
      for (const usageClass of info.usageClasses) {
        expect(HARNESS_USAGE_CLASSES,).toContain(usageClass,);
      }
    }
  });

  it("keeps subscriptionBacked consistent with the usage-class list", () => {
    for (const flavor of HARNESS_FLAVORS) {
      const info = HARNESS_PROVIDER_TOS[flavor];
      expect(info.subscriptionBacked,).toBe(info.usageClasses.includes("subscription-backed",),);
    }
  });

  it("routes every note through the localized harness.tos.note namespace", () => {
    for (const flavor of HARNESS_FLAVORS) {
      expect(HARNESS_PROVIDER_TOS[flavor].noteKey,).toMatch(/^harness\.tos\.note\./,);
    }
  });

  it("gates only the subscription-login flavors, never local/API runners", () => {
    expect(HARNESS_PROVIDER_TOS.omp.subscriptionBacked,).toBe(false,);
    expect(HARNESS_PROVIDER_TOS.opencode.subscriptionBacked,).toBe(false,);
    expect(HARNESS_PROVIDER_TOS.codex.subscriptionBacked,).toBe(true,);
    expect(HARNESS_PROVIDER_TOS["claude-code"].subscriptionBacked,).toBe(true,);
    expect(HARNESS_PROVIDER_TOS["gemini-cli"].subscriptionBacked,).toBe(false,);
    expect(HARNESS_PROVIDER_TOS.cline.subscriptionBacked,).toBe(false,);
    expect(HARNESS_PROVIDER_TOS.cursor.subscriptionBacked,).toBe(false,);
    expect(HARNESS_PROVIDER_TOS.goose.subscriptionBacked,).toBe(false,);
    expect(HARNESS_PROVIDER_TOS.kiro.subscriptionBacked,).toBe(false,);
  });

  it("marks local and api classes — the ungated ones — in the union", () => {
    expect(HARNESS_USAGE_CLASSES,).toContain("local",);
    expect(HARNESS_USAGE_CLASSES,).toContain("api",);
  });
});

describe("providerTosInfo", () => {
  it("defaults an omitted flavor to the shipped default flavor", () => {
    expect(providerTosInfo(),).toBe(HARNESS_PROVIDER_TOS[DEFAULT_HARNESS_FLAVOR],);
    expect(DEFAULT_HARNESS_FLAVOR,).toBe("omp",);
  });

  it("resolves every flavor and trims through the same table", () => {
    for (const flavor of HARNESS_FLAVORS) {
      expect(providerTosInfo(flavor,),).toBe(HARNESS_PROVIDER_TOS[flavor],);
    }
  });

  it("throws on a flavor with no metadata", () => {
    expect(() => providerTosInfo("bedrock",)).toThrow(/no provider ToS metadata/,);
  });
});

// Resource contract: pure functions over the in-code matrix — no shared
// state, no DB, no ports. Parallel-safe.
describe("providerTosGated (fail-closed dispatch gate input)", () => {
  it("gates exactly the subscription-backed flavors", () => {
    expect(providerTosGated("omp",),).toBe(false,);
    expect(providerTosGated("opencode",),).toBe(false,);
    expect(providerTosGated("codex",),).toBe(true,);
    expect(providerTosGated("claude-code",),).toBe(true,);
  });

  it("treats an omitted flavor as the default (omp — local, ungated)", () => {
    expect(providerTosGated(),).toBe(false,);
  });

  it("deny-by-default: an unknown flavor is GATED, never auto-allowed", () => {
    expect(providerTosGated("bedrock",),).toBe(true,);
  });

  describe("providerTosRestriction (flavor x auth-mode, fail-closed)", () => {
    it("classifies flavor×auth-mode entitlements; unknown flavor/auth fails closed restricted; API-key codex is unrestricted while ChatGPT-sign-in codex is restricted; cursor subscription restricted, BYOK cursor unrestricted", () => {
      expect(providerTosRestriction("codex", "api-key",),).toBe("unrestricted-api",);
      expect(providerTosRestriction("codex", "subscription-signin",),).toBe("coding-plan-restricted",);
      expect(providerTosRestriction("codex", "subscription",),).toBe("coding-plan-restricted",);
      expect(providerTosRestriction("cursor", "subscription",),).toBe("coding-plan-restricted",);
      expect(providerTosRestriction("cursor", "byok",),).toBe("unrestricted-api",);
      expect(providerTosRestriction("cursor", "api-key",),).toBe("unrestricted-api",);
      expect(providerTosRestriction("bedrock", "api-key",),).toBe("coding-plan-restricted",);
      expect(providerTosRestriction("codex",),).toBe("coding-plan-restricted",);
      expect(providerTosRestriction("codex", "mystery-mode",),).toBe("coding-plan-restricted",);
      expect(providerTosRestriction("omp", "local",),).toBe("local",);
    });

    it("gemini-cli consumer profile classified restricted (deprecated entitlement)", () => {
      expect(providerTosRestriction("gemini-cli",),).toBe("coding-plan-restricted",);
      expect(providerTosRestriction("gemini-cli", "subscription",),).toBe("coding-plan-restricted",);
      expect(providerTosRestriction("gemini-cli", "api-key",),).toBe("unrestricted-api",);
    });

    it("cursor subscription profile no longer ungated", () => {
      expect(providerTosRestriction("cursor",),).not.toBe("unrestricted-api",);
      expect(providerTosRestriction("cursor", "subscription",),).toBe("coding-plan-restricted",);
      // Programming gate unchanged: cursor stays ungated there.
      expect(providerTosGated("cursor",),).toBe(false,);
    });
  });
});

describe("ProviderTosApplicability matrix", () => {
  const DEFAULT_RESTRICTION: Record<HarnessFlavor, TosRestriction> = {
    omp: "unrestricted-api",
    opencode: "unrestricted-api",
    codex: "coding-plan-restricted",
    "claude-code": "coding-plan-restricted",
    hermes: "unrestricted-api",
    openclaw: "unrestricted-api",
    antigravity: "coding-plan-restricted",
    "gemini-cli": "coding-plan-restricted",
    cline: "unrestricted-api",
    cursor: "coding-plan-restricted",
    goose: "unrestricted-api",
    kiro: "unrestricted-api",
  };

  it("derives the same restriction as the pre-matrix resolver for every flavor x auth mode", () => {
    const apiModes = ["api-key", "byok", "apikey", "api_key",];
    const subscriptionModes = ["subscription", "subscription-signin", "oauth", "sign-in", "signin", "chatgpt-signin",];
    for (const flavor of HARNESS_FLAVORS) {
      for (const mode of apiModes) {
        expect(providerTosRestriction(flavor, mode,),).toBe("unrestricted-api",);
      }

      expect(providerTosRestriction(flavor, "local",),).toBe("local",);
      for (const mode of subscriptionModes) {
        expect(providerTosRestriction(flavor, mode,),).toBe("coding-plan-restricted",);
      }

      expect(providerTosRestriction(flavor,),).toBe(DEFAULT_RESTRICTION[flavor],);
      expect(providerTosRestriction(flavor, "mystery-mode",),).toBe(DEFAULT_RESTRICTION[flavor],);
      expect(deriveTosRestriction(HARNESS_PROVIDER_TOS_APPLICABILITY[flavor].unknown,),).toBe(
        DEFAULT_RESTRICTION[flavor],
      );
    }

    for (const mode of [...apiModes, ...subscriptionModes, "local", undefined, "mystery-mode",]) {
      expect(providerTosRestriction("bedrock", mode,),).toBe("coding-plan-restricted",);
    }
  });

  it("allows codex chat on api-key but keeps codex subscription chat unknown", () => {
    const api = providerTosApplicability("codex", entitlementForAuthMode("api-key",),);
    const subscription = providerTosApplicability("codex", entitlementForAuthMode("subscription-signin",),);
    expect(api.uses.chat.verdict,).toBe("allowed",);
    expect(subscription.uses.chat.verdict,).toBe("unknown",);
    expect(subscription.uses.chat.optIn,).toBe("admin-ack",);
  });

  it("denies raw proxy for a cursor subscription while BYOK cursor is api", () => {
    expect(providerTosApplicability("cursor", "subscription",).channels.rawProxy,).toBe("denied",);
    const byok = providerTosApplicability("cursor", entitlementForAuthMode("byok",),);
    expect(byok.entitlement,).toBe("api",);
    expect(byok.channels.rawProxy,).toBe("allowed",);
  });

  it("denies the dead gemini-cli consumer entitlement with an effective date", () => {
    const consumer = providerTosApplicability("gemini-cli", "subscription",);
    expect(consumer.uses.chat.verdict,).toBe("denied",);
    expect(consumer.uses.chat.effectiveFrom,).toBe("2026-06-18",);
  });

  it("gives every row a provenance record", () => {
    for (const flavor of HARNESS_FLAVORS) {
      for (const entitlement of TOS_ENTITLEMENTS) {
        const row = HARNESS_PROVIDER_TOS_APPLICABILITY[flavor][entitlement];
        expect(row.entitlement,).toBe(entitlement,);
        expect(row.matrixVersion,).toBe(TOS_MATRIX_VERSION,);
        expect(row.dataUse.provenance.checkedAt,).toBeTruthy();
        for (const use of Object.values(row.uses,)) {
          expect(["explicit-official", "inferred", "community-report",],).toContain(use.confidence,);
          expect(["official-terms", "official-help", "community", "repo-inference",],).toContain(use.sourceKind,);
          expect(use.checkedAt,).toBeTruthy();
        }
      }
    }
  });

  it("never marks an allowed or denied use as ackable", () => {
    for (const flavor of HARNESS_FLAVORS) {
      for (const entitlement of TOS_ENTITLEMENTS) {
        for (const use of Object.values(HARNESS_PROVIDER_TOS_APPLICABILITY[flavor][entitlement].uses,)) {
          if (use.verdict !== "unknown") { expect(use.optIn,).toBe("none",); }
        }
      }
    }
  });

  it("never silently allows a non-coding subscription use", () => {
    for (const flavor of HARNESS_FLAVORS) {
      const row = HARNESS_PROVIDER_TOS_APPLICABILITY[flavor].subscription;
      for (const useClass of ["chat", "roleplay", "assistant", "image-generation", "background-aux",] as const) {
        expect(row.uses[useClass].verdict,).not.toBe("allowed",);
      }

      expect(Object.values(row.uses,).some((use,) => use.verdict !== "allowed"),).toBe(true,);
    }
  });
});
