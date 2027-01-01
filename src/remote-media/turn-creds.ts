// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Ephemeral TURN credentials for coturn `use-auth-secret` mode.
 *
 * Algorithm (coturn docs): `username = "${expiresAtSec}:${userId}"`,
 * `credential = base64(HMAC-SHA1(secret, username))`, where `expiresAtSec`
 * is a unix timestamp after which coturn rejects the credentials.
 *
 * `userId` must not contain `:`, whitespace, or control characters: `:`
 * is the expiry separator in the username, so such ids are rejected
 * rather than encoded (per-user ids in loop-lore never need them). Error
 * messages never include the secret.
 */
import { createHmac, } from "node:crypto";

export interface EphemeralTurnCredentials {
  username: string;
  credential: string;
  expiresAtSec: number;
}

function hasForbiddenUserIdChar(userId: string,): boolean {
  for (const ch of userId) {
    const code = ch.codePointAt(0,) ?? 0;
    if (ch === ":" || code <= 0x20 || code === 0x7f) { return true; }
  }

  return false;
}

export function mintEphemeralTurnCredentials(
  secret: string,
  userId: string,
  ttlSec: number,
  nowMs: number = Date.now(),
): EphemeralTurnCredentials {
  if (typeof secret !== "string" || secret.length === 0) {
    throw new TypeError("TURN secret must be a non-empty string",);
  }

  if (
    typeof userId !== "string" ||
    userId.length === 0 ||
    hasForbiddenUserIdChar(userId,)
  ) {
    throw new TypeError(
      "userId must be a non-empty string without ':', whitespace, or control characters",
    );
  }

  if (typeof ttlSec !== "number" || !Number.isFinite(ttlSec,) || ttlSec <= 0) {
    throw new TypeError("ttlSec must be a finite positive number",);
  }

  if (typeof nowMs !== "number" || !Number.isFinite(nowMs,)) {
    throw new TypeError("nowMs must be a finite number",);
  }

  const expiresAtSec = Math.floor(nowMs / 1000,) + Math.trunc(ttlSec,);
  const username = `${expiresAtSec}:${userId}`;
  const credential = createHmac("sha1", secret,).update(username,).digest("base64",);
  return { username, credential, expiresAtSec, };
}
