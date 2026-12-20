// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Provider ToS matrix tests: the per-flavor mapping must stay complete over
 * HARNESS_FLAVORS, class-valid, and subscription-flag-consistent. Pure —
 * parallel-safe.
 */
import { describe, expect, it, } from "bun:test";
import { HARNESS_FLAVORS, } from "../../config/schema/harness";
import { DEFAULT_HARNESS_FLAVOR, } from "./flavor-factories";
import {
  HARNESS_PROVIDER_TOS,
  HARNESS_USAGE_CLASSES,
  providerTosGated,
  providerTosInfo,
  providerTosRestriction,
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
