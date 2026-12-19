// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Regression tests: the JWT `role` claim never widens authority — the
 * `users` row is the only role source, and the `sessions` row the only
 * identity source.
 *
 * Contracts pinned (TASK-add-security-regression-tests-for-critical-high-
 * bugs, auth sub-lane):
 *  - A validly-signed token whose `role` claim says "admin" must yield the
 *    DATABASE role in the request context. A refactor that trusts
 *    `payload.role` (e.g. `userRole: payload.role`) would let any valid
 *    low-privilege token mint an admin context.
 *  - A role claim cannot mint the Solo identity either — solo fallback is
 *    reserved for requests presenting NO token (the B4 contract, extended
 *    to the claim axis).
 *  - Revocation outranks any claim: a deleted session row denies even an
 *    admin-claiming token.
 *  - Identity binding follows `sessions.user_id`, not the token's `sub`
 *    claim (`resolveUserIdFromRequest`).
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import type { Kysely, } from "kysely";
import { signJwt, } from "../../auth/jwt";
import type { AuthConfig, } from "../../config/schema/auth";
import { UserRole, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertSessions, insertUsers, } from "../../test-utils/insert-helpers";
import { authenticate, } from "./authenticate";
import { authenticateRequest, } from "./authenticate-request";
import { resetSoloUserCache, } from "./solo-user";
import { resolveUserIdFromRequest, } from "./token";

const JWT_SECRET = "test-secret-must-be-at-least-32-chars-long-aaaa";

/** `required: false` — single-user local mode with a signing secret. */
const SOLO_CONFIG = {
  required: false,
  registrationOpen: false,
  sessionTimeoutHours: 24,
  maxSessionsPerUser: 5,
  demoUsername: "demo",
  demoAutoSetup: false,
  jwtSecret: JWT_SECRET,
  legacyOpaqueTokenFallback: false,
} as const satisfies AuthConfig;

/** Auth enforced — no solo/guest escape hatches. */
const REQUIRED_CONFIG = {
  required: true,
  registrationOpen: false,
  sessionTimeoutHours: 24,
  maxSessionsPerUser: 5,
  demoUsername: "demo",
  demoAutoSetup: false,
  guestAccess: false,
  jwtSecret: JWT_SECRET,
  legacyOpaqueTokenFallback: false,
} as const satisfies AuthConfig;

function futureExpiry(): string {
  return new Date(Date.now() + 86_400_000,).toISOString();
}

function bearer(token: string,): Request {
  return new Request("http://localhost/api/chats", {
    headers: { Authorization: `Bearer ${token}`, },
  },);
}

function cookieBearer(token: string,): Request {
  return new Request("http://localhost/api/chats", {
    headers: { Cookie: `ll_token=${token}`, },
  },);
}

/** Seed a live-session user and sign a token with an arbitrary role CLAIM. */
async function seedWithClaim(
  db: Kysely<DB>,
  name: string,
  dbRole: UserRole,
  claimRole: string,
  opts: { skipSession?: boolean } = {},
): Promise<{ userId: string; token: string }> {
  const userId = await insertUsers(db, name, name, { role: dbRole, },);
  const sessionId = opts.skipSession
    ? "revoked-session-id"
    : await insertSessions(db, userId, "token-hash", futureExpiry(),);

  const token = await signJwt({
    secret: JWT_SECRET,
    userId,
    role: claimRole,
    sessionId,
    expiresInSeconds: 3600,
  },);

  return { userId, token, };
}

let db: Kysely<DB>;

beforeEach(async () => {
  createLogger({ level: "error", },);
  ({ db, } = await createTestDb());
},);

afterEach(async () => {
  resetSoloUserCache();
  await db.destroy();
},);

describe("authenticate — DB role authority over the role claim", () => {
  it("an admin role claim on a user-role account yields the DB role, never admin", async () => {
    const { userId, token, } = await seedWithClaim(db, "escalator", UserRole.User, "admin",);
    const result = await authenticate({ request: bearer(token,), database: db, authConfig: SOLO_CONFIG, },);
    expect("context" in result,).toBe(true,);
    if (!("context" in result)) { throw new Error("expected context",); }
    expect(result.context.userId,).toBe(userId,);
    expect(result.context.userRole,).toBe(UserRole.User,);
  });

  it("a solo role claim does not mint the Solo identity — that path is no-token only", async () => {
    const { token, } = await seedWithClaim(db, "solo-claimant", UserRole.User, UserRole.Solo,);
    const result = await authenticate({ request: bearer(token,), database: db, authConfig: SOLO_CONFIG, },);
    expect("context" in result,).toBe(true,);
    if (!("context" in result)) { throw new Error("expected context",); }
    expect(result.context.userRole,).toBe(UserRole.User,);
    expect(result.context.sessionId,).not.toBeNull();
  });

  it("control: an admin-claim token on a genuinely-admin account authenticates as admin", async () => {
    const { userId, token, } = await seedWithClaim(db, "real-admin", UserRole.Admin, "admin",);
    const result = await authenticate({ request: bearer(token,), database: db, authConfig: REQUIRED_CONFIG, },);
    expect("context" in result,).toBe(true,);
    if (!("context" in result)) { throw new Error("expected context",); }
    expect(result.context.userId,).toBe(userId,);
    expect(result.context.userRole,).toBe(UserRole.Admin,);
  });

  it("revocation outranks the claim — a deleted session denies an admin-claiming token", async () => {
    const { token, } = await seedWithClaim(db, "revoked-admin", UserRole.User, "admin", { skipSession: true, },);
    const result = await authenticate({ request: bearer(token,), database: db, authConfig: SOLO_CONFIG, },);
    expect(result instanceof Response,).toBe(true,);
    if (!(result instanceof Response)) { throw new Error("expected 401",); }
    expect(result.status,).toBe(401,);
  });
});

describe("authenticateRequest — full seam keeps the DB role", () => {
  it("an admin-claim token through the integration-token-first seam still gets the DB role", async () => {
    const { userId, token, } = await seedWithClaim(db, "chain-escalator", UserRole.User, "admin",);
    const result = await authenticateRequest({ request: bearer(token,), database: db, authConfig: SOLO_CONFIG, },);
    expect(result instanceof Response,).toBe(false,);
    if (result instanceof Response) { throw new Error("expected a resolution",); }
    expect(result.context.userId,).toBe(userId,);
    expect(result.context.userRole,).toBe(UserRole.User,);
    expect(result.credential,).toBeNull();
  });
});

describe("resolveUserIdFromRequest — identity binding follows the session row", () => {
  it("resolves the session owner, not the token's sub claim, when they disagree", async () => {
    const ownerId = await insertUsers(db, "session-owner", "Session Owner", { role: UserRole.User, },);
    const otherId = await insertUsers(db, "claim-subject", "Claim Subject", { role: UserRole.User, },);
    const sid = await insertSessions(db, ownerId, "token-hash", futureExpiry(),);
    // The token's `sub` names `otherId`; the live session row is owned by `ownerId`.
    const token = await signJwt({
      secret: JWT_SECRET,
      userId: otherId,
      role: "user",
      sessionId: sid,
      expiresInSeconds: 3600,
    },);

    const resolved = await resolveUserIdFromRequest(cookieBearer(token,), db, "demo", SOLO_CONFIG,);

    expect(resolved,).toBe(ownerId,);
    expect(resolved,).not.toBe(otherId,);
  });
});
