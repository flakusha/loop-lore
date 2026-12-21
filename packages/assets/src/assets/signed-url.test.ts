// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit tests for signed asset URLs.
 *
 * Covers signing + verification: round-trip, expiry, tamper detection,
 * action/asset binding, and secret resolution policy.
 */

import { describe, expect, test, } from "bun:test";
import {
  assetSigningEpoch,
  isSignedUrlAction,
  MAX_SIGNED_URL_TTL_SECONDS,
  resolveSignedUrlSecret,
  signAssetUrl,
  verifyAssetUrl,
} from "./signed-url";

const SECRET = "test-hmac-secret-0123456789";
const ASSET = "asset-123";
const OWNER = "owner-456";
const NOW = 1_700_000_000_000; // fixed epoch ms for determinism

describe("signed asset URLs", () => {
  test("sign + verify round-trips for a valid unexpired token", async () => {
    const signed = await signAssetUrl({ secret: SECRET, assetId: ASSET, ownerId: OWNER, action: "raw", now: NOW, },);

    expect(signed.expiresAt,).toBe(NOW + 900_000,);
    expect(signed.token.length,).toBeGreaterThan(20,);

    const result = await verifyAssetUrl({
      secret: SECRET,
      token: signed.token,
      assetId: ASSET,
      ownerId: OWNER,
      action: "raw",
      expiresAt: signed.expiresAt,
      now: NOW + 1000,
    },);

    expect(result,).toEqual({ valid: true, },);
  });

  test("honors a custom expiry", async () => {
    const signed = await signAssetUrl({
      secret: SECRET,
      assetId: ASSET,
      ownerId: OWNER,
      action: "download",
      expiresInSeconds: 60,
      now: NOW,
    },);

    expect(signed.expiresAt,).toBe(NOW + 60_000,);
  });

  test("rejects an expired token", async () => {
    const signed = await signAssetUrl({ secret: SECRET, assetId: ASSET, ownerId: OWNER, action: "raw", now: NOW, },);

    const result = await verifyAssetUrl({
      secret: SECRET,
      token: signed.token,
      assetId: ASSET,
      ownerId: OWNER,
      action: "raw",
      expiresAt: signed.expiresAt,
      now: signed.expiresAt + 1,
    },);

    expect(result,).toEqual({ valid: false, reason: "expired", },);
  });

  test("rejects a token for the wrong asset id", async () => {
    const signed = await signAssetUrl({ secret: SECRET, assetId: ASSET, ownerId: OWNER, action: "raw", now: NOW, },);

    const result = await verifyAssetUrl({
      secret: SECRET,
      token: signed.token,
      assetId: "other-asset",
      ownerId: OWNER,
      action: "raw",
      expiresAt: signed.expiresAt,
      now: NOW,
    },);

    expect(result,).toEqual({ valid: false, reason: "bad_signature", },);
  });

  test("rejects a token used with a different action", async () => {
    const signed = await signAssetUrl({ secret: SECRET, assetId: ASSET, ownerId: OWNER, action: "raw", now: NOW, },);

    const result = await verifyAssetUrl({
      secret: SECRET,
      token: signed.token,
      assetId: ASSET,
      ownerId: OWNER,
      action: "download",
      expiresAt: signed.expiresAt,
      now: NOW,
    },);

    expect(result,).toEqual({ valid: false, reason: "bad_signature", },);
  });

  test("rejects a tampered token", async () => {
    const signed = await signAssetUrl({ secret: SECRET, assetId: ASSET, ownerId: OWNER, action: "raw", now: NOW, },);
    const tampered = `${signed.token.slice(0, -2,)}aa`;

    const result = await verifyAssetUrl({
      secret: SECRET,
      token: tampered,
      assetId: ASSET,
      ownerId: OWNER,
      action: "raw",
      expiresAt: signed.expiresAt,
      now: NOW,
    },);

    expect(result,).toEqual({ valid: false, reason: "bad_signature", },);
  });

  test("rejects a token equal to the expected signature's first byte repeated (constant-time guard)", async () => {
    // Regression: a constant-time compare that XORs every byte against only
    // b[0] would accept a 32-byte token of all-equal bytes matching the first
    // byte of the real signature — enabling forgery. Lock it down.
    const signed = await signAssetUrl({ secret: SECRET, assetId: ASSET, ownerId: OWNER, action: "raw", now: NOW, },);
    const firstByte = signed.token.slice(0, 1,);
    const forged = firstByte.repeat(signed.token.length,);

    const result = await verifyAssetUrl({
      secret: SECRET,
      token: forged,
      assetId: ASSET,
      ownerId: OWNER,
      action: "raw",
      expiresAt: signed.expiresAt,
      now: NOW,
    },);

    expect(result,).toEqual({ valid: false, reason: "bad_signature", },);
  });

  test("rejects a token signed with a different secret", async () => {
    const signed = await signAssetUrl({ secret: SECRET, assetId: ASSET, ownerId: OWNER, action: "raw", now: NOW, },);

    const result = await verifyAssetUrl({
      secret: "a-different-secret",
      token: signed.token,
      assetId: ASSET,
      ownerId: OWNER,
      action: "raw",
      expiresAt: signed.expiresAt,
      now: NOW,
    },);

    expect(result,).toEqual({ valid: false, reason: "bad_signature", },);
  });

  test("rejects a non-finite expiry as malformed", async () => {
    const result = await verifyAssetUrl({
      secret: SECRET,
      token: "whatever",
      assetId: ASSET,
      ownerId: OWNER,
      action: "raw",
      expiresAt: NaN,
      now: NOW,
    },);

    expect(result,).toEqual({ valid: false, reason: "malformed", },);
  });

  test("rejects a token that is not valid base64url as malformed", async () => {
    const result = await verifyAssetUrl({
      secret: SECRET,
      token: "!!!not-base64url!!!",
      assetId: ASSET,
      ownerId: OWNER,
      action: "raw",
      expiresAt: NOW + 1000,
      now: NOW,
    },);

    expect(result,).toEqual({ valid: false, reason: "malformed", },);
  });

  test("rejects a token after the bound owner changes", async () => {
    const signed = await signAssetUrl({ secret: SECRET, assetId: ASSET, ownerId: OWNER, action: "raw", now: NOW, },);

    const result = await verifyAssetUrl({
      secret: SECRET,
      token: signed.token,
      assetId: ASSET,
      ownerId: "a-different-owner",
      action: "raw",
      expiresAt: signed.expiresAt,
      now: NOW,
    },);

    expect(result,).toEqual({ valid: false, reason: "bad_signature", },);
  });

  test("epoch-bound token round-trips while the asset state is unchanged", async () => {
    const epoch = assetSigningEpoch({ owner_id: OWNER, visibility: "private", encryption_tier: "none", }, [],);
    const signed = await signAssetUrl({
      secret: SECRET,
      assetId: ASSET,
      ownerId: OWNER,
      action: "raw",
      epoch,
      now: NOW,
    },);

    const result = await verifyAssetUrl({
      secret: SECRET,
      token: signed.token,
      assetId: ASSET,
      ownerId: OWNER,
      action: "raw",
      expiresAt: signed.expiresAt,
      epoch,
      now: NOW,
    },);

    expect(result,).toEqual({ valid: true, },);
  });

  test("rejects an epoch-bound token after visibility or share changes", async () => {
    const asset = { owner_id: OWNER, visibility: "private", encryption_tier: "none", };
    const mintedEpoch = assetSigningEpoch(asset, ["share-1",],);
    const signed = await signAssetUrl({
      secret: SECRET,
      assetId: ASSET,
      ownerId: OWNER,
      action: "raw",
      epoch: mintedEpoch,
      now: NOW,
    },);

    const verifyWith = (epoch: string,) =>
      verifyAssetUrl({
        secret: SECRET,
        token: signed.token,
        assetId: ASSET,
        ownerId: OWNER,
        action: "raw",
        expiresAt: signed.expiresAt,
        epoch,
        now: NOW,
      },);

    expect(await verifyWith(mintedEpoch,),).toEqual({ valid: true, },);
    expect(await verifyWith(assetSigningEpoch({ ...asset, visibility: "public", }, ["share-1",],),),)
      .toEqual({ valid: false, reason: "bad_signature", },);

    expect(await verifyWith(assetSigningEpoch(asset, [],),),)
      .toEqual({ valid: false, reason: "bad_signature", },);
  });

  test("an owner-only token does not verify under an epoch", async () => {
    const signed = await signAssetUrl({ secret: SECRET, assetId: ASSET, ownerId: OWNER, action: "raw", now: NOW, },);
    const result = await verifyAssetUrl({
      secret: SECRET,
      token: signed.token,
      assetId: ASSET,
      ownerId: OWNER,
      action: "raw",
      expiresAt: signed.expiresAt,
      epoch: assetSigningEpoch({ owner_id: OWNER, visibility: "private", encryption_tier: "none", }, [],),
      now: NOW,
    },);

    expect(result,).toEqual({ valid: false, reason: "bad_signature", },);
  });

  test("clamps an absurd expiry to the one-hour ceiling", async () => {
    const signed = await signAssetUrl({
      secret: SECRET,
      assetId: ASSET,
      ownerId: OWNER,
      action: "raw",
      expiresInSeconds: 10 * 365 * 24 * 3600,
      now: NOW,
    },);

    expect(signed.expiresAt,).toBe(NOW + MAX_SIGNED_URL_TTL_SECONDS * 1000,);
  });

  test("falls back to the default for a negative, zero or non-finite expiry", async () => {
    for (const expiresInSeconds of [-60, 0, Number.NaN, Number.POSITIVE_INFINITY,]) {
      const signed = await signAssetUrl({
        secret: SECRET,
        assetId: ASSET,
        ownerId: OWNER,
        action: "raw",
        expiresInSeconds,
        now: NOW,
      },);

      expect(signed.expiresAt,).toBe(NOW + 900_000,);
    }
  });
});

describe("assetSigningEpoch", () => {
  const asset = { owner_id: "owner", visibility: "private", encryption_tier: "none", };

  test("changes with owner, visibility, encryption tier and shares", () => {
    const base = assetSigningEpoch(asset, [],);
    expect(assetSigningEpoch({ ...asset, owner_id: "other", }, [],),).not.toBe(base,);
    expect(assetSigningEpoch({ ...asset, visibility: "public", }, [],),).not.toBe(base,);
    expect(assetSigningEpoch({ ...asset, encryption_tier: "chat", }, [],),).not.toBe(base,);
    expect(assetSigningEpoch(asset, ["share-1",],),).not.toBe(base,);
  });

  test("is insensitive to share order", () => {
    expect(assetSigningEpoch(asset, ["b", "a",],),).toBe(assetSigningEpoch(asset, ["a", "b",],),);
  });
});

describe("isSignedUrlAction", () => {
  test("accepts the four serve actions", () => {
    for (const a of ["raw", "download", "thumb", "compressed",]) {
      expect(isSignedUrlAction(a,),).toBe(true,);
    }
  });

  test("rejects unknown actions", () => {
    expect(isSignedUrlAction("admin",),).toBe(false,);
    expect(isSignedUrlAction("",),).toBe(false,);
  });
});

describe("resolveSignedUrlSecret", () => {
  test("prefers assets secret over jwt secret", () => {
    expect(resolveSignedUrlSecret("assets-secret", "jwt-secret",),).toBe("assets-secret",);
  });

  test("falls back to jwt secret when assets secret is empty", () => {
    expect(resolveSignedUrlSecret("", "jwt-secret",),).toBe("jwt-secret",);
    expect(resolveSignedUrlSecret(undefined, "jwt-secret",),).toBe("jwt-secret",);
  });

  test("returns null when both are unset (fail closed)", () => {
    expect(resolveSignedUrlSecret(undefined, undefined,),).toBeNull();
    expect(resolveSignedUrlSecret("", "",),).toBeNull();
  });

  test("does not throw on fallback (warn is best-effort, optional)", () => {
    // The one-shot warn uses `getLog()?.warn(...)` — if no logger is bound
    // (test harness without init), it silently no-ops. Verify the function
    // still returns the resolved secret in that case. The one-shot latch
    // suppresses only the warn, not the resolution.
    expect(resolveSignedUrlSecret("", "jwt-a",),).toBe("jwt-a",);
    expect(resolveSignedUrlSecret(undefined, "jwt-b",),).toBe("jwt-b",);
    expect(resolveSignedUrlSecret("", "jwt-c",),).toBe("jwt-c",);
  });
});
