// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/middleware/auth/agent-token.test.ts — the `llra_` agent-token bridge
// seam for the scoped project reads. The bridge REUSES the RSI agent API
// verifier (`verifyAgentToken`): these tests pin that reuse (hash lookup,
// revoked/expired fail-closed) plus the exact-path confinement (only the
// four project shapes engage; every other path defers untouched).
//
// Resource contract (parallel-safe): ONE :memory: SQLite PER TEST — created
// in beforeEach, destroyed in afterEach; unique token/user ids per test;
// no ports, no env, no sleeps (expiry uses explicit past instants).

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { AGENT_TOKEN_PREFIX, mintAgentToken, } from "../../agent/api/auth";
import type { AuthConfig, } from "../../config/schema/auth";
import { AgentTokenScope, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertAgentTokens, insertIntegrationTokens, insertUsers, } from "../../test-utils/insert-helpers";
import { principalKind, } from "../principal-kind";
import { agentTokenContext, resolveAgentTokenAuth, } from "./agent-token";
import { authenticateRequest, } from "./authenticate-request";
import { INTEGRATION_TOKEN_PREFIX, mintIntegrationToken, } from "./integration-token";

const JWT_SECRET = "test-secret-must-be-at-least-32-chars-long-aaaa";

/** required:true deployment — token clients only. */
const REQUIRED_CONFIG = {
  required: true,
  registrationOpen: false,
  sessionTimeoutHours: 24,
  maxSessionsPerUser: 5,
  demoUsername: "demo",
  demoAutoSetup: false,
  jwtSecret: JWT_SECRET,
  legacyOpaqueTokenFallback: false,
} as const satisfies AuthConfig;

/** Solo mode (app default) — a downgrade a presented token must NOT get. */
const SOLO_CONFIG = { ...REQUIRED_CONFIG, required: false, } as const satisfies AuthConfig;

let testDb: TestDb;
let db: Kysely<DB>;
let counter = 0;

beforeEach(async () => {
  testDb = await createTestDb();
  db = testDb.db;
},);

afterEach(async () => {
  await destroyTestDb(testDb,);
},);

/** Seed a live agent-token row and return { raw, id }. */
async function seedAgentToken(opts: {
  scope?: AgentTokenScope;
  revokedAt?: string | null;
  expiresAt?: string | null;
} = {},): Promise<{ raw: string; id: string }> {
  const minted = mintAgentToken();
  const id = await insertAgentTokens(db, minted.hash, opts.scope ?? AgentTokenScope.Worktree, {
    revoked_at: opts.revokedAt ?? null,
    expires_at: opts.expiresAt === undefined ? minted.expiresAt : opts.expiresAt,
  },);

  return { raw: minted.raw, id, };
}

/** Seed a live integration-token row (issuer `none` = a fresh admin user). */
async function seedIntegrationToken(): Promise<{ raw: string; id: string }> {
  const issuer = `at-issuer-admin-${++counter}`;
  await insertUsers(db, issuer, "Issuer Admin", { id: issuer, },);
  const minted = mintIntegrationToken();
  const id = await insertIntegrationTokens(db, "agent-token", minted.hash, "read", issuer, {
    expires_at: minted.expiresAt,
  },);

  return { raw: minted.raw, id, };
}

function bearer(value: string | null, pathname = "/api/v1/projects",): Request {
  return new Request(`http://localhost${pathname}`, {
    method: "GET",
    headers: value === null ? {} : { authorization: `Bearer ${value}`, },
  },);
}

describe("resolveAgentTokenAuth — branch routing", () => {
  test("no bearer and non-llra_ bearers defer to the JWT chain", async () => {
    expect((await resolveAgentTokenAuth({ request: bearer(null,), database: db, },)).kind,).toBe(
      "not-agent-token",
    );

    expect(
      (await resolveAgentTokenAuth({
        request: bearer("eyJhbGciOiJIUzI1NiJ9.e30.signature",),
        database: db,
      },)).kind,
    ).toBe("not-agent-token",);

    const llri = await seedIntegrationToken();
    expect(
      (await resolveAgentTokenAuth({ request: bearer(llri.raw,), database: db, },)).kind,
    ).toBe("not-agent-token",);
  });

  test("a valid llra_ bearer OFF the project shapes defers untouched (no verify, no stamp)", async () => {
    const { raw, id, } = await seedAgentToken();
    for (
      const path of [
        "/api/v1/chats",
        "/api/v1/projectsXYZ",
        "/api/v1/projects/a/b/c/d",
        "/api/v1/integrations/chat.send",
      ] as const
    ) {
      expect(
        (await resolveAgentTokenAuth({ request: bearer(raw, path,), database: db, },)).kind,
      ).toBe("not-agent-token",);
    }

    const row = await db.selectFrom("agent_tokens",).select("last_used_at",).where("id", "=", id,).executeTakeFirst();
    expect(row?.last_used_at ?? null,).toBeNull();
  });

  test("a valid llra_ bearer on each project shape resolves", async () => {
    const { raw, id, } = await seedAgentToken();
    for (
      const path of [
        "/api/v1/projects",
        "/api/v1/projects/prj_1",
        "/api/v1/projects/prj_1/worktrees",
        "/api/v1/projects/prj_1/worktrees/feat-sib",
        "/api/v1/projects/prj_1/enrol",
        "/api/v1/projects/prj_1/heartbeat",
        "/api/v1/projects/prj_1/instances",
        "/api/v1/projects/",
      ] as const
    ) {
      const result = await resolveAgentTokenAuth({ request: bearer(raw, path,), database: db, },);
      expect(result.kind,).toBe("resolved",);
      if (result.kind === "resolved") { expect(result.token.id,).toBe(id,); }
    }
  });

  test("bogus, revoked and expired llra_ bearers on-path are rejected", async () => {
    expect(
      (await resolveAgentTokenAuth({
        request: bearer(`${AGENT_TOKEN_PREFIX}deadbeef`,),
        database: db,
      },)).kind,
    ).toBe("rejected",);

    const revoked = await seedAgentToken({ revokedAt: new Date().toISOString(), },);
    expect(
      (await resolveAgentTokenAuth({ request: bearer(revoked.raw,), database: db, },)).kind,
    ).toBe("rejected",);

    const expired = await seedAgentToken({ expiresAt: "2000-01-01T00:00:00.000Z", },);
    expect(
      (await resolveAgentTokenAuth({ request: bearer(expired.raw,), database: db, },)).kind,
    ).toBe("rejected",);
  });
});

describe("agentTokenContext — subject binding", () => {
  test("binds to the token id as an external-agent with no RBAC inheritance", () => {
    const ctx = agentTokenContext({ id: "tok-1", scope: AgentTokenScope.Check, },);

    expect(ctx.principalKind,).toBe(principalKind("external-agent",),);
    expect(ctx.userId,).toBe("tok-1",);
    // userRole null: the token principal can never reach admin guards.
    expect(ctx.userRole,).toBeNull();
    expect(ctx.sessionId,).toBeNull();
    expect(ctx.credentialId,).toBe("tok-1",);
    expect(ctx.credentialName,).toBeNull();
    expect(ctx.credentialScope,).toBe(AgentTokenScope.Check,);
  });
});

describe("authenticateRequest — llra_ bridge", () => {
  test("a valid token on a project path resolves external-agent keyed on the agent_tokens row", async () => {
    const { raw, id, } = await seedAgentToken();
    const result = await authenticateRequest({
      request: bearer(raw, "/api/v1/projects/prj_1/worktrees",),
      database: db,
      authConfig: REQUIRED_CONFIG,
    },);

    expect("context" in result,).toBe(true,);
    if (!("context" in result)) { throw new Error("expected context",); }
    expect(result.context.principalKind,).toBe(principalKind("external-agent",),);
    expect(result.context.credentialId,).toBe(id,);
    expect(result.context.userRole,).toBeNull();
    expect(result.credential?.id,).toBe(id,);
  });

  test("any valid tier resolves (no AgentTokenScope gate on the read-only bridge)", async () => {
    for (const scope of Object.values(AgentTokenScope,)) {
      const { raw, id, } = await seedAgentToken({ scope, },);
      const result = await resolveAgentTokenAuth({ request: bearer(raw,), database: db, },);
      expect(result.kind,).toBe("resolved",);
      if (result.kind === "resolved") { expect(result.token.scope,).toBe(scope,); }
      void id;
    }
  });

  test("a valid token OFF the project paths keeps the pre-bridge behavior (JWT chain 401)", async () => {
    const { raw, } = await seedAgentToken();
    const result = await authenticateRequest({
      request: bearer(raw, "/api/v1/chats",),
      database: db,
      authConfig: REQUIRED_CONFIG,
    },);

    expect(result instanceof Response,).toBe(true,);
    if (result instanceof Response) { expect(result.status,).toBe(401,); }
  });

  test("bogus/revoked tokens on-path are 401 even in SOLO mode — never the solo identity", async () => {
    const revoked = await seedAgentToken({ revokedAt: new Date().toISOString(), },);
    for (const raw of [`${AGENT_TOKEN_PREFIX}forged`, revoked.raw,]) {
      const result = await authenticateRequest({
        request: bearer(raw,),
        database: db,
        authConfig: SOLO_CONFIG,
      },);

      expect(result instanceof Response,).toBe(true,);
      if (result instanceof Response) { expect(result.status,).toBe(401,); }
    }
  });

  test("llri_ on a project path still resolves via the integration seam, keyed on its own row", async () => {
    const { raw, id, } = await seedIntegrationToken();
    const result = await authenticateRequest({
      request: bearer(raw,),
      database: db,
      authConfig: REQUIRED_CONFIG,
    },);

    expect("context" in result,).toBe(true,);
    if (!("context" in result)) { throw new Error("expected context",); }
    expect(result.context.principalKind,).toBe(principalKind("external-agent",),);
    // Deliberately NOT bridged: the integration id has no rsi rows, so the
    // project scope stays empty downstream.
    expect(result.context.credentialId,).toBe(id,);
    expect(result.context.credentialId,).not.toBe(raw,);
  });

  test("an INTEGRATION_TOKEN_PREFIX-shaped forgery never resolves as an agent token", async () => {
    await seedAgentToken();
    const result = await resolveAgentTokenAuth({
      request: bearer(`${INTEGRATION_TOKEN_PREFIX}deadbeef`,),
      database: db,
    },);

    expect(result.kind,).toBe("not-agent-token",);
  });
});
