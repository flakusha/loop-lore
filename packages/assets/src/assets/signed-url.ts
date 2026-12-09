// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Asset signed URL generation + verification.
 *
 * Signed URLs allow an asset's raw/download/thumb/compressed endpoints to be
 * served to a requester who holds a valid, time-limited HMAC token, without
 * requiring a fresh authenticated session on every request. This powers the
 * in-chat asset preview + linkage side panel (Item 7) and prevents direct
 * enumeration of the serve endpoints.
 *
 * A signed URL looks like:
 *   /api/assets/:id/raw?expires=<epochMs>&sig=<base64url(HMAC)>
 *
 * The signature is HMAC-SHA256 over the string
 * `${action}:${assetId}:${expiresAtMs}:${ownerId}`, base64url-encoded, or over
 * `v2:${action}:${assetId}:${expiresAtMs}:${ownerId}:${epoch}` when an asset
 * authorization epoch is supplied (see `assetSigningEpoch`). Tokens are bound to a
 * single asset + serve action and expire at `expiresAtMs`. Verification is
 * constant-time.
 *
 * Uses the Web Crypto API (same as src/auth/jwt.ts). No external deps.
 */

import { getChildLogger, } from "../../../../src/logger/index";
import { DOMAIN_INFO, domainKey, } from "../../../../src/utils/hkdf";
import { base64urlDecode, base64urlEncode, } from "./base64url";

const SIGNED_URL_ACTIONS = ["raw", "download", "thumb", "compressed", "matted",] as const;
/** */
export type SignedUrlAction = (typeof SIGNED_URL_ACTIONS)[number];

/**
 * Type guard for signed-URL actions.
 * @param value - candidate action string
 * @returns true when the value is a known signed-URL action
 */
export function isSignedUrlAction(value: string,): value is SignedUrlAction {
  return (SIGNED_URL_ACTIONS as readonly string[]).includes(value,);
}

/**
 * Lazily resolve the module logger (null before logger init).
 * @returns the cached child logger, or null outside test/logger contexts
 */
function getLog() {
  return getChildLogger("assets/signed-url",);
}

/**
 * Workaround for Bun's Uint8Array generics vs Web Crypto BufferSource.
 * @param arr - source bytes
 * @returns the same bytes typed as a fixed ArrayBuffer view
 */
function toBufferSource(arr: Uint8Array,): Uint8Array<ArrayBuffer> {
  return arr as unknown as Uint8Array<ArrayBuffer>;
}

/**
 * Derive the asset signed-URL HMAC key from the resolved secret.
 *
 * SECURITY (BUG-jwtsecret-reused-across-three-security-domains): when the
 * caller falls back to `auth.jwtSecret` (via `resolveSignedUrlSecret`), the
 * same upstream secret is consumed here, by `src/auth/jwt.ts`, and by
 * `src/nsfw/pii-redaction.ts`. HKDF-SHA256 with a domain-specific info
 * keeps the resulting HMAC keys independent.
 * @param secret - raw secret material (HKDF-scoped per asset domain)
 * @returns the imported HMAC CryptoKey
 */
async function importSecretKey(secret: string,): Promise<CryptoKey> {
  const subkey = await domainKey(secret, DOMAIN_INFO.ASSETS_SIGNED_URL, 32,);
  return crypto.subtle.importKey(
    "raw",
    toBufferSource(subkey,),
    { name: "HMAC", hash: "SHA-256", },
    false,
    ["sign", "verify",],
  );
}

/**
 * Constant-time compare of two byte arrays. Length mismatch short-circuits.
 * @param a - first operand
 * @param b - second operand
 * @returns true when both arrays hold identical bytes
 */
function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array,): boolean {
  if (a.length !== b.length) { return false; }
  let diff = 0;
  for (const [i, byte,] of a.entries()) {
    diff |= byte ^ b[i]!;
  }

  return diff === 0;
}

/** Lifetime used when the requested expiry is absent or invalid. */
const DEFAULT_SIGNED_URL_TTL_SECONDS = 900;
/**
 * Hard ceiling on a signed-URL lifetime. A misconfigured
 * `assets.signedUrlExpirySeconds` must not mint an effectively permanent
 * link; one hour is enough for any browser/media fetch that needs it.
 */
export const MAX_SIGNED_URL_TTL_SECONDS = 3600;

/**
 * Clamp a requested lifetime into `(0, MAX_SIGNED_URL_TTL_SECONDS]`.
 * Non-finite or non-positive values fall back to the default.
 * @param requested - requested lifetime in seconds
 * @returns a safe lifetime in seconds
 */
function clampExpirySeconds(requested: number | undefined,): number {
  if (requested === undefined || !Number.isFinite(requested,) || requested <= 0) {
    return DEFAULT_SIGNED_URL_TTL_SECONDS;
  }

  return Math.min(requested, MAX_SIGNED_URL_TTL_SECONDS,);
}

/**
 * Canonical signed payload. The owner id is bound in so a token stops
 * verifying as soon as ownership changes; actor ids are UUIDs and never
 * contain the `:` separator. An optional epoch binds the rest of the asset
 * authorization state (visibility, encryption tier, shares); without one the
 * original owner-only payload is kept for legacy minters.
 * @param action
 * @param assetId
 * @param expiresAt
 * @param ownerId
 * @param epoch
 * @returns the string the HMAC covers
 */
function signedPayload(
  action: SignedUrlAction,
  assetId: string,
  expiresAt: number,
  ownerId: string,
  epoch?: string,
): string {
  const base = `${action}:${assetId}:${expiresAt}:${ownerId}`;
  return epoch === undefined ? base : `v2:${base}:${epoch}`;
}

/**
 * Asset authorization epoch: a stable fingerprint of the asset state a signed
 * URL is bound to. Any owner, visibility, encryption-tier or share-set change
 * yields a different epoch, so a token minted under the old state stops
 * verifying. Share ids are sorted, so row order never matters.
 * @param asset - Asset row fields that gate access
 * @param shareIds - Ids of the asset share grants
 * @returns the epoch string embedded in the signed payload
 */
export function assetSigningEpoch(
  asset: { owner_id: string; visibility: string; encryption_tier: string },
  shareIds: readonly string[],
): string {
  return `${asset.owner_id}:${asset.visibility}:${asset.encryption_tier}:${[...shareIds,].sort().join(",",)}`;
}

// ── Public API ────────────────────────────────────────────────

/** */
export interface SignAssetUrlOpts {
  secret: string;
  assetId: string;
  /** Current owner of the asset; bound into the signature. */
  ownerId: string;
  action: SignedUrlAction;
  /** Lifetime in seconds from now. Defaults to 900, capped at 3600. */
  expiresInSeconds?: number;
  /**
   * Asset authorization epoch (see `assetSigningEpoch`). When set, the token
   * stops verifying as soon as the asset owner, visibility, encryption tier,
   * or share set changes.
   */
  epoch?: string;
  /** Injection point for deterministic tests. */
  now?: number;
}

/** */
export interface SignedUrlToken {
  /** base64url HMAC-SHA256 signature over the signed payload (see module docs). */
  token: string;
  /** Expiry as epoch milliseconds. */
  expiresAt: number;
}

/**
 * Sign a time-limited URL token for an asset serve action.
 * @param opts
 * @returns Signed token + absolute expiry (ms epoch).
 */
export async function signAssetUrl(opts: SignAssetUrlOpts,): Promise<SignedUrlToken> {
  const now = opts.now ?? Date.now();
  const expiresAt = now + clampExpirySeconds(opts.expiresInSeconds,) * 1000;

  const encoder = new TextEncoder();
  const payload = signedPayload(opts.action, opts.assetId, expiresAt, opts.ownerId, opts.epoch,);
  const key = await importSecretKey(opts.secret,);
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    toBufferSource(encoder.encode(payload,),),
  );

  getLog()?.debug("signed asset url", { assetId: opts.assetId, action: opts.action, expiresAt, },);
  return { token: base64urlEncode(new Uint8Array(signature,),), expiresAt, };
}

/** */
export interface VerifyAssetUrlOpts {
  secret: string;
  token: string;
  assetId: string;
  /** Current owner of the asset; must match the value bound at signing. */
  ownerId: string;
  action: SignedUrlAction;
  /** Expiry (epoch ms) extracted from the signed URL query. */
  expiresAt: number;
  /** Asset authorization epoch the token must have been minted under. */
  epoch?: string;
  /** Injection point for deterministic tests. */
  now?: number;
}

/** */
export type SignedUrlVerifyResult =
  | { valid: true }
  | { valid: false; reason: "malformed" | "bad_signature" | "expired" };

/**
 * Verify a signed URL token for an asset + action at the given expiry.
 * Recomputes the HMAC over the signed payload (owner, plus the authorization
 * epoch when supplied) and compares constant-time; rejects on bad signature or
 * expiry.
 * @param opts
 * @returns void
 */
export async function verifyAssetUrl(opts: VerifyAssetUrlOpts,): Promise<SignedUrlVerifyResult> {
  if (!Number.isFinite(opts.expiresAt,)) {
    return { valid: false, reason: "malformed", };
  }

  try {
    const encoder = new TextEncoder();
    const payload = signedPayload(opts.action, opts.assetId, opts.expiresAt, opts.ownerId, opts.epoch,);
    const key = await importSecretKey(opts.secret,);
    const signature = await crypto.subtle.sign(
      "HMAC",
      key,
      toBufferSource(encoder.encode(payload,),),
    );

    const expected = base64urlEncode(new Uint8Array(signature,),);

    if (!timingSafeEqualBytes(base64urlDecode(opts.token,), base64urlDecode(expected,),)) {
      return { valid: false, reason: "bad_signature", };
    }

    const now = opts.now ?? Date.now();
    if (opts.expiresAt <= now) {
      return { valid: false, reason: "expired", };
    }

    return { valid: true, };
  } catch (error) {
    getLog()?.warn(
      "malformed signed url",
      { error: error instanceof Error ? error.stack ?? error.message : String(error,), },
    );

    return { valid: false, reason: "malformed", };
  }
}

/**
 * Resolve the effective HMAC secret for signed URLs.
 * Prefers `assets.signedUrlSecret`; falls back to `auth.jwtSecret`.
 * Returns null when neither is configured — callers must fail closed.
 *
 * SECURITY (BUG-jwtsecret-reused-across-three-security-domains): when the
 * fallback path engages, the same `auth.jwtSecret` is consumed here AND by
 * `src/auth/jwt.ts` AND by `src/nsfw/pii-redaction.ts`. HKDF domain
 * separation makes the subkeys independent, but sharing the upstream
 * secret still concentrates blast radius. Emit a one-shot warn so the
 * operator knows to set `ASSETS_SIGNED_URL_SECRET` and stop sharing.
 * @param assetsSecret
 * @param jwtSecret
 * @returns void
 */
export function resolveSignedUrlSecret(
  assetsSecret: string | undefined,
  jwtSecret: string | undefined,
): string | null {
  const hasAssets = !!(assetsSecret && assetsSecret.length > 0);
  const hasJwt = !!(jwtSecret && jwtSecret.length > 0);
  if (hasAssets) { return assetsSecret!; }
  if (hasJwt) {
    if (!_fallbackWarned) {
      _fallbackWarned = true;
      getLog()?.warn(
        "assets.signedUrlSecret is unset — falling back to auth.jwtSecret. " +
          "Set ASSETS_SIGNED_URL_SECRET to stop sharing one upstream secret " +
          "across JWT signing, asset URL signing, and PII pseudonymization.",
        { domains: ["jwt-sign", "assets-signed-url", "nsfw-pii", "telemetry-pii",], },
      );
    }

    return jwtSecret!;
  }

  return null;
}

/** One-shot latch so the warn fires at most once per process. */
let _fallbackWarned = false;
