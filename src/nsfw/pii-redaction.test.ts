// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for NSFW PII redaction module.
 *
 * BUG-pii-redaction-hardcoded-dev-fallback-secret-no-prod-guard:
 *   `NSFW_PII_SECRET` unset must throw in production (NODE_ENV ∈ {production,
 *   staging, anything not explicitly development/test/dev}).
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import {
  applyNsfwMetadataRedaction,
  buildUserNotificationBody,
  isNsfwGateReason,
  NOTIFICATION_BODY_MAX_CHARS,
  NSFW_GATE_REASONS,
  NSFW_METADATA_MAX_BYTES,
  NSFW_USER_BODIES,
} from "./pii-redaction";

const ORIGINAL_NODE_ENV = process.env["NODE_ENV"];
const ORIGINAL_SECRET = process.env["NSFW_PII_SECRET"];

describe("NSFW PII redaction secret resolution", () => {
  beforeEach(async () => {
    delete process.env["NSFW_PII_SECRET"];
    const { resetNsfwPiiSecretCache, } = await import("./pii-redaction");
    resetNsfwPiiSecretCache();
  },);

  afterEach(() => {
    if (ORIGINAL_NODE_ENV === undefined) {
      delete process.env["NODE_ENV"];
    } else {
      process.env["NODE_ENV"] = ORIGINAL_NODE_ENV;
    }

    if (ORIGINAL_SECRET === undefined) {
      delete process.env["NSFW_PII_SECRET"];
    } else {
      process.env["NSFW_PII_SECRET"] = ORIGINAL_SECRET;
    }
  },);

  it("throws when NSFW_PII_SECRET unset and NODE_ENV=production", async () => {
    process.env["NODE_ENV"] = "production";
    const { hashId, resetNsfwPiiSecretCache, } = await import("./pii-redaction");
    resetNsfwPiiSecretCache();
    await expect(hashId("user-1",),).rejects.toThrow(/NSFW_PII_SECRET/,);
  });

  it("throws when NSFW_PII_SECRET unset and NODE_ENV=staging", async () => {
    process.env["NODE_ENV"] = "staging";
    const { hashId, resetNsfwPiiSecretCache, } = await import("./pii-redaction");
    resetNsfwPiiSecretCache();
    await expect(hashId("user-1",),).rejects.toThrow(/NSFW_PII_SECRET/,);
  });

  it("throws when NSFW_PII_SECRET unset and NODE_ENV is unset (default = production-like)", async () => {
    delete process.env["NODE_ENV"];
    const { hashId, resetNsfwPiiSecretCache, } = await import("./pii-redaction");
    resetNsfwPiiSecretCache();
    await expect(hashId("user-1",),).rejects.toThrow(/NSFW_PII_SECRET/,);
  });

  it("uses env NSFW_PII_SECRET when set, regardless of NODE_ENV", async () => {
    process.env["NODE_ENV"] = "production";
    process.env["NSFW_PII_SECRET"] = "a".repeat(48,);
    const { hashId, resetNsfwPiiSecretCache, } = await import("./pii-redaction");
    resetNsfwPiiSecretCache();
    await expect(hashId("user-1",),).resolves.toMatch(/^[0-9a-f]{64}$/,);
  });

  it("prefers merged-Config secret over process.env", async () => {
    process.env["NODE_ENV"] = "production";
    process.env["NSFW_PII_SECRET"] = "e".repeat(48,);
    const { hashId, resetNsfwPiiSecretCache, } = await import("./pii-redaction");
    resetNsfwPiiSecretCache();
    const fromEnv = await hashId("user-1",);
    const fromConfig = await hashId("user-1", "c".repeat(48,),);
    expect(fromConfig,).toMatch(/^[0-9a-f]{64}$/,);
    expect(fromConfig,).not.toBe(fromEnv,);
  });
});

describe("NSFW gate reason enum", () => {
  it("accepts every value in NSFW_GATE_REASONS", () => {
    for (const reason of NSFW_GATE_REASONS) {
      expect(isNsfwGateReason(reason,),).toBe(true,);
    }
  });

  it("rejects unknown and case-mangled strings", () => {
    expect(isNsfwGateReason("consent_missing ",),).toBe(false,);
    expect(isNsfwGateReason("CONSENT_MISSING",),).toBe(false,);
    expect(isNsfwGateReason("not-a-reason",),).toBe(false,);
    expect(isNsfwGateReason("",),).toBe(false,);
  });

  it("rejects non-string values", () => {
    expect(isNsfwGateReason(17,),).toBe(false,);
    expect(isNsfwGateReason(null,),).toBe(false,);
    expect(isNsfwGateReason(undefined,),).toBe(false,);
    expect(isNsfwGateReason({ reason: "blocked", },),).toBe(false,);
  });
});

describe("applyNsfwMetadataRedaction", () => {
  it("returns an empty object for missing metadata", () => {
    expect(applyNsfwMetadataRedaction(undefined,),).toEqual({},);
  });

  it("strips known PII keys and never keeps their values", () => {
    const out = applyNsfwMetadataRedaction({
      userMessage: "TOPSECRET-PII-42",
      errorStack: "TOPSECRET-PII-42",
      role: "admin",
    },);

    expect(JSON.stringify(out,).includes("TOPSECRET-PII-42",),).toBe(false,);
    expect(out["role"],).toBe("admin",);
    expect(Object.hasOwn(out, "userMessage",),).toBe(false,);
    expect(Object.hasOwn(out, "errorStack",),).toBe(false,);
  });

  it("strips suffix-family keys case-insensitively", () => {
    const out = applyNsfwMetadataRedaction({
      lastUserMessage: "m",
      promptContent: "c",
      draftText: "t",
      UserContent: "u",
      reason: "age_gate_not_passed",
    },);

    expect(out,).toEqual({ reason: "age_gate_not_passed", },);
  });

  it("drops long string values but keeps values at the boundary", () => {
    const out = applyNsfwMetadataRedaction({
      long: "x".repeat(257,),
      boundary: "y".repeat(256,),
      count: 3,
    },);

    expect(out["long"],).toBeUndefined();
    expect(out["boundary"],).toBe("y".repeat(256,),);
    expect(out["count"],).toBe(3,);
  });

  it("never mutates the input", () => {
    const input: Record<string, unknown> = { role: "admin", userMessage: "secret", };
    applyNsfwMetadataRedaction(input,);
    expect(input["userMessage"],).toBe("secret",);
  });

  it("truncates oversized payloads to the key manifest", () => {
    const big: Record<string, unknown> = {};
    for (let i = 0; i < 6; i++) {
      big[`k${i}`] = "z".repeat(200,);
    }

    const out = applyNsfwMetadataRedaction(big,);
    expect(out["_truncated"],).toBe(true,);
    expect(out["originalKeys"],).toEqual(Object.keys(big,),);
    expect(JSON.stringify(out,).includes("zzz",),).toBe(false,);
    expect(NSFW_METADATA_MAX_BYTES,).toBe(1024,);
  });
});

describe("buildUserNotificationBody", () => {
  it("serves the canned body and ignores the admin reason entirely", () => {
    const body = buildUserNotificationBody("block", "User 4f8a2b posted illegal content per case #123",);
    expect(body,).toBe(NSFW_USER_BODIES["block"] ?? "",);
    expect(body,).toBe("You can no longer interact with NSFW content.",);
    expect(body.includes("4f8a2b",),).toBe(false,);
    expect(body.includes("case #123",),).toBe(false,);
  });

  it("maps every canned action type to a non-empty body", () => {
    for (const actionType of Object.keys(NSFW_USER_BODIES,)) {
      const body = buildUserNotificationBody(actionType, "admin-only detail",);
      expect(body.length,).toBeGreaterThan(0,);
      expect(body.includes("admin-only detail",),).toBe(false,);
    }
  });

  it("prefers a trimmed reasonOverride over the canned body", () => {
    const body = buildUserNotificationBody("block", "hidden", "  Your access changed.  ",);
    expect(body,).toBe("Your access changed.",);
  });

  it("falls back to the canned body for a whitespace-only override", () => {
    const body = buildUserNotificationBody("unblock", "hidden", "   ",);
    expect(body,).toBe("Your NSFW access has been restored.",);
  });

  it("falls back to a generic template for unknown action types", () => {
    const body = buildUserNotificationBody("shadow_ban_wave", "hidden",);
    expect(body,).toBe("A moderation action was applied to your account: shadow_ban_wave.",);
  });

  it("caps overrides at the notification limit", () => {
    const long = "a".repeat(600,);
    const body = buildUserNotificationBody("block", "hidden", long,);
    expect(body.length,).toBe(NOTIFICATION_BODY_MAX_CHARS,);
    expect(body,).toBe("a".repeat(NOTIFICATION_BODY_MAX_CHARS,),);
    expect(NOTIFICATION_BODY_MAX_CHARS,).toBe(500,);
  });
});
