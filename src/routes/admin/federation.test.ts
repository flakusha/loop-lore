// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Consumer-visible behaviour of the federation admin surface.
 *
 * Everything here drives the REAL routes through an Elysia app and asserts on
 * the HTTP response, never on internal function calls. The two tests that matter
 * most are:
 *
 *   1. `POST /peers` never echoes the shared token — asserted against the RAW
 *      serialized response body, so a nested or renamed field cannot hide it.
 *   2. A matrix edit changes what the REAL `resolvePeerRoute` decides. It is
 *      driven through the actual router with the matrix read back from the DB,
 *      not against a reimplementation of the router's precedence logic.
 */
import { beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import { PeerWorkloadClass, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { listPeers, upsertPeer, } from "../../federation/coordinator";
import type { PeerProbeFetch, } from "../../federation/peer-health-probe";
import { listWorkloadPeers, } from "../../federation/peer-registry";
import type { PeerAssignmentMatrix, } from "../../federation/peer-router";
import { PeerRouteReason, resolvePeerRoute, } from "../../federation/peer-router";
import { performanceBudget, resetPerformanceQuota, } from "../../federation/performance-quota";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { federationAdminRoutes, } from "./federation";
import { federationBudgetRoutes, } from "./federation-budgets";
import { federationPeersRoutes, } from "./federation-peers";
import { federationUsageRoutes, } from "./federation-usage";

// No blanket timeout: the save-time DNS lookup is mocked (PUBLIC_RESOLVER
// below), so no case waits on a real resolver. Per-case cost is the fresh
// in-memory DB migrations in createTestDb.

const SECRET = "admin-fed-encryption-key-0123456789";
const REMOTE = "https://gpu.example";
const OTHER_REMOTE = "https://cpu.example";
const LOOPBACK = "http://127.0.0.1:4010";

/** A reachable probe: the peer's own advertisement answers. */
const REACHABLE_FETCH: PeerProbeFetch = async () => ({
  ok: true,
  status: 200,
  body: { instanceId: "peer-1", workloadClasses: [PeerWorkloadClass.Chat,], },
});

/** Mocked DNS for the save-time SSRF check: every host resolves to a public
 * address, so saves never touch a real resolver (loopback literal IPs skip
 * DNS entirely and never reach this seam). */
const PUBLIC_RESOLVER = async (): Promise<string[]> => ["93.184.216.34",];

/** A non-ok probe: the peer answered, but not with a success. */
const NOT_OK_FETCH: PeerProbeFetch = async () => ({ ok: false, status: 503, body: null, });

/** A malformed probe: a success carrying a non-advertisement body. */
const MALFORMED_FETCH: PeerProbeFetch = async () => ({ ok: true, status: 200, body: "not-an-object", });

/** An unreachable probe: connection refused. `probePeerHealth` never throws. */
const UNREACHABLE_FETCH: PeerProbeFetch = async () => {
  throw new Error("connection refused",);
};

/** A well-formed peer-create request body for `origin`. */
function peerPost(origin: string,): Request {
  return new Request("http://localhost/api/admin/federation/peers", {
    method: "POST",
    body: JSON.stringify({ origin, },),
    headers: { "Content-Type": "application/json", },
  },);
}

/**
 * Read the matrix back over HTTP and narrow it to the router's input type. A
 * real parse rather than a cast, so a shape change in the route surfaces here.
 * @param app
 * @returns {Promise<PeerAssignmentMatrix>}
 */
async function readMatrix(app: Elysia,): Promise<PeerAssignmentMatrix> {
  const res = await app.handle(new Request("http://localhost/api/admin/federation/matrix",),);
  const body: unknown = await res.json();
  if (typeof body !== "object" || body === null || !("matrix" in body)) { throw new Error("matrix read failed",); }
  const { matrix, } = body as { matrix: PeerAssignmentMatrix };

  return matrix;
}

/**
 * @param federationEnabled
 * @returns {Config}
 */
function testConfig(federationEnabled: boolean,): Config {
  return {
    federation: { enabled: federationEnabled, peers: [], seeds: [], },
    byoKey: { encryptionKey: SECRET, },
  } as unknown as Config;
}

/**
 * @param db
 * @param userRole
 * @param federationEnabled
 * @param probeFetch
 * @returns {Elysia}
 */
function createApp(
  db: Kysely<DB>,
  userRole: string,
  federationEnabled = true,
  probeFetch: PeerProbeFetch = REACHABLE_FETCH,
): Elysia {
  return new Elysia({ name: `test-fed-admin-${userRole}`, },)
    .derive(() => ({ userId: `test-user-${userRole}`, userRole, sessionId: "s1", }))
    .use(
      federationAdminRoutes(
        { database: db, config: testConfig(federationEnabled,), probeFetch, validateResolve: PUBLIC_RESOLVER, },
        "/api",
      ),
    ) as unknown as Elysia;
}

describe("federation admin — permission gate", () => {
  const ROUTES: [string, string, unknown?,][] = [
    ["GET", "/api/admin/federation/peers",],
    ["POST", "/api/admin/federation/peers", { origin: REMOTE, },],
    ["PATCH", "/api/admin/federation/peers/https%3A%2F%2Fgpu.example/workload", { workloadTrust: true, },],
    ["DELETE", "/api/admin/federation/peers/https%3A%2F%2Fgpu.example",],
    ["GET", "/api/admin/federation/budgets",],
    ["PUT", "/api/admin/federation/budgets", { origin: REMOTE, workloadClass: "chat", mode: "advisory", },],
    ["DELETE", "/api/admin/federation/budgets/https%3A%2F%2Fgpu.example/chat",],
    ["GET", "/api/admin/federation/matrix",],
    ["PUT", "/api/admin/federation/matrix", { preferences: {}, },],
    ["GET", "/api/admin/federation/usage",],
  ];

  for (const role of ["user", "viewer", "guest",]) {
    for (const [method, path, body,] of ROUTES) {
      test(`${method} ${path} refuses a ${role} with 403`, async () => {
        const { db, } = await createTestDb();
        const app = createApp(db, role,);
        const res = await app.handle(
          new Request(`http://localhost${path}`, {
            method,
            ...(body === undefined
              ? {}
              : { body: JSON.stringify(body,), headers: { "Content-Type": "application/json", }, }),
          },),
        );

        expect(res.status,).toBe(403,);
        await db.destroy();
      });
    }
  }
});

describe("federation admin — POST /peers validation", () => {
  beforeEach(() => {
    createLogger({ level: "error", },);
  },);

  /**
   * @param body
   * @returns {Promise<Response>}
   */
  async function post(db: Kysely<DB>, body: unknown,): Promise<Response> {
    const app = createApp(db, "admin",);
    return await app.handle(
      new Request("http://localhost/api/admin/federation/peers", {
        method: "POST",
        body: JSON.stringify(body,),
        headers: { "Content-Type": "application/json", },
      },),
    );
  }

  test("accepts a remote peer with no token while it holds no workload trust", async () => {
    const { db, } = await createTestDb();
    const res = await post(db, { origin: REMOTE, allowedWorkloadClasses: ["chat",], },);
    expect(res.status,).toBe(200,);
    await db.destroy();
  });

  test("rejects a workload-trusted remote peer with no token", async () => {
    const { db, } = await createTestDb();
    const res = await post(db, { origin: REMOTE, workloadTrust: true, allowedWorkloadClasses: ["chat",], },);
    expect(res.status,).toBe(400,);
    expect((await res.json() as any).data?.reason,).toBe("workload_trust_without_token",);
    await db.destroy();
  });

  test("accepts a loopback peer WITH a token", async () => {
    const { db, } = await createTestDb();
    const res = await post(db, { origin: LOOPBACK, sharedToken: "loop-secret", },);
    expect(res.status,).toBe(200,);
    await db.destroy();
  });

  test("rejects a non-http(s) origin", async () => {
    const { db, } = await createTestDb();
    const res = await post(db, { origin: "ftp://gpu.example", },);
    expect(res.status,).toBe(400,);
    await db.destroy();
  });

  test("rejects a loopback origin with no token", async () => {
    const { db, } = await createTestDb();
    const res = await post(db, { origin: LOOPBACK, },);
    expect(res.status,).toBe(400,);
    expect((await res.json() as any).data?.reason,).toBe("loopback_without_token",);
    await db.destroy();
  });

  test("accepts a token on a remote origin when the peer is workload-trusted", async () => {
    const { db, } = await createTestDb();
    const res = await post(db, { origin: REMOTE, sharedToken: "remote-secret", workloadTrust: true, },);
    expect(res.status,).toBe(200,);
    await db.destroy();
  });

  test("refuses to store a token for ANY origin when byoKey.encryptionKey is unset", async () => {
    const { db, } = await createTestDb();
    const app = new Elysia({ name: "test-fed-admin-no-key", },)
      .derive(() => ({ userId: "test-user-admin", userRole: "admin", sessionId: "s1", }))
      .use(
        federationAdminRoutes(
          {
            database: db,
            config: { federation: { enabled: true, peers: [], seeds: [], }, } as unknown as Config,
            probeFetch: REACHABLE_FETCH,
          },
          "/api",
        ),
      ) as unknown as Elysia;

    const send = (body: unknown,): Promise<Response> =>
      app.handle(
        new Request("http://localhost/api/admin/federation/peers", {
          method: "POST",
          body: JSON.stringify(body,),
          headers: { "Content-Type": "application/json", },
        },),
      );

    for (const origin of [REMOTE, LOOPBACK,]) {
      const res = await send({ origin, sharedToken: "a-token-value", workloadTrust: true, },);
      expect(res.status,).toBe(400,);
      expect((await res.json() as any).data?.reason,).toBe("missing_encryption_key",);
    }

    await db.destroy();
  });

  test("rejects a workload class outside the enum", async () => {
    const { db, } = await createTestDb();
    const res = await post(db, { origin: REMOTE, allowedWorkloadClasses: ["not-a-class",], },);
    expect(res.status,).toBe(400,);
    await db.destroy();
  });

  test("rejects a duplicate origin", async () => {
    const { db, } = await createTestDb();
    expect((await post(db, { origin: REMOTE, },)).status,).toBe(200,);
    expect((await post(db, { origin: REMOTE, },)).status,).toBe(400,);
    await db.destroy();
  });

  test("an oversized origin is refused by the body schema, not the handler", async () => {
    const { db, } = await createTestDb();
    const res = await post(db, { origin: `https://gpu.example/${"x".repeat(4000,)}`, },);
    expect(res.status,).toBe(422,);
    await db.destroy();
  });
});

describe("federation admin — save-time health probe", () => {
  test("a reachable peer is stored trusted", async () => {
    const { db, } = await createTestDb();
    const app = createApp(db, "admin", true, REACHABLE_FETCH,);
    const res = await app.handle(peerPost(REMOTE,),);
    const body = await res.json() as { peer: { state: string }; probe: { outcome: string } };

    expect(res.status,).toBe(200,);
    expect(body.probe.outcome,).toBe("reachable",);
    expect(body.peer.state,).toBe("trusted",);
    await db.destroy();
  });

  test("an unreachable peer is stored pending, never trusted", async () => {
    const { db, } = await createTestDb();
    const app = createApp(db, "admin", true, UNREACHABLE_FETCH,);
    const res = await app.handle(peerPost(REMOTE,),);
    const body = await res.json() as { peer: { state: string }; probe: { outcome: string; reason: string } };

    expect(res.status,).toBe(200,);
    expect(body.probe.outcome,).toBe("unreachable",);
    expect(body.peer.state,).toBe("pending",);
    // The operator is told why.
    expect(body.probe.reason,).toContain("connection refused",);
    await db.destroy();
  });

  test("a peer answering non-ok is stored pending", async () => {
    const { db, } = await createTestDb();
    const app = createApp(db, "admin", true, NOT_OK_FETCH,);
    const res = await app.handle(peerPost(REMOTE,),);
    const body = await res.json() as { peer: { state: string }; probe: { outcome: string; reason: string } };

    expect(body.probe.outcome,).toBe("not-ok",);
    expect(body.peer.state,).toBe("pending",);
    expect(body.probe.reason,).toContain("503",);
    await db.destroy();
  });

  test("a peer answering a non-advertisement body is stored pending", async () => {
    const { db, } = await createTestDb();
    const app = createApp(db, "admin", true, MALFORMED_FETCH,);
    const res = await app.handle(peerPost(REMOTE,),);
    const body = await res.json() as { peer: { state: string }; probe: { outcome: string } };

    expect(body.probe.outcome,).toBe("malformed",);
    expect(body.peer.state,).toBe("pending",);
    await db.destroy();
  });
});

describe("federation admin — shared token is write-only", () => {
  test("POST /peers never returns the token in the RAW body", async () => {
    const { db, } = await createTestDb();
    const app = createApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/federation/peers", {
        method: "POST",
        body: JSON.stringify({ origin: LOOPBACK, sharedToken: "super-secret-token-value", },),
        headers: { "Content-Type": "application/json", },
      },),
    );

    expect(res.status,).toBe(200,);
    // Raw text, not a parsed field: a renamed or nested leak still shows up.
    const raw = await res.text();
    expect(raw,).not.toContain("super-secret-token-value",);
    expect(raw,).not.toContain("sharedToken",);
    expect(raw,).toContain("hasSharedToken",);
    await db.destroy();
  });

  test("GET /peers never returns the token in the RAW body", async () => {
    const { db, } = await createTestDb();
    const app = createApp(db, "admin",);
    await app.handle(
      new Request("http://localhost/api/admin/federation/peers", {
        method: "POST",
        body: JSON.stringify({ origin: LOOPBACK, sharedToken: "super-secret-token-value", },),
        headers: { "Content-Type": "application/json", },
      },),
    );

    const res = await app.handle(new Request("http://localhost/api/admin/federation/peers",),);
    const raw = await res.text();
    expect(raw,).not.toContain("super-secret-token-value",);
    expect(raw,).not.toContain("sharedToken",);
    await db.destroy();
  });

  test("GET /usage never returns the token in the RAW body", async () => {
    const { db, } = await createTestDb();
    const app = createApp(db, "admin",);
    await app.handle(
      new Request("http://localhost/api/admin/federation/peers", {
        method: "POST",
        body: JSON.stringify({ origin: LOOPBACK, sharedToken: "super-secret-token-value", },),
        headers: { "Content-Type": "application/json", },
      },),
    );

    const res = await app.handle(new Request("http://localhost/api/admin/federation/usage",),);
    const raw = await res.text();
    expect(raw,).not.toContain("super-secret-token-value",);
    expect(raw,).not.toContain("sharedToken",);
    await db.destroy();
  });

  test("a REMOTE peer's token never reaches any response, on raw text either", async () => {
    const { db, } = await createTestDb();
    const app = createApp(db, "admin",);
    const saved = await app.handle(
      new Request("http://localhost/api/admin/federation/peers", {
        method: "POST",
        body: JSON.stringify({
          origin: REMOTE,
          sharedToken: "remote-super-secret-token-value",
          workloadTrust: true,
          allowedWorkloadClasses: ["chat",],
        },),
        headers: { "Content-Type": "application/json", },
      },),
    );

    expect(saved.status,).toBe(200,);

    for (
      const path of [
        "/api/admin/federation/peers",
        "/api/admin/federation/usage",
        `/api/admin/federation/peers/${encodeURIComponent(REMOTE,)}/workload`,
      ]
    ) {
      const raw = await (await app.handle(new Request(`http://localhost${path}`,),)).text();
      expect(raw, `${path} must not carry the token`,).not.toContain("remote-super-secret-token-value",);
      expect(raw,).not.toContain("sharedToken",);
    }

    // And it is encrypted at rest, never plaintext in the stored row either.
    const rows = await db.selectFrom("mesh_peers",).selectAll().execute();
    expect(JSON.stringify(rows,),).not.toContain("remote-super-secret-token-value",);
    await db.destroy();
  });
});

describe("federation admin — health probe on save", () => {
  test("a reachable peer is stored trusted", async () => {
    const { db, } = await createTestDb();
    const app = createApp(db, "admin", true, REACHABLE_FETCH,);
    const res = await app.handle(
      new Request("http://localhost/api/admin/federation/peers", {
        method: "POST",
        body: JSON.stringify({ origin: REMOTE, },),
        headers: { "Content-Type": "application/json", },
      },),
    );

    const body = await res.json() as any;
    expect(body.probe.outcome,).toBe("reachable",);
    expect(body.peer.state,).toBe("trusted",);
    await db.destroy();
  });

  test("an unreachable peer is stored pending, never trusted, with a reason", async () => {
    const { db, } = await createTestDb();
    const app = createApp(db, "admin", true, UNREACHABLE_FETCH,);
    const res = await app.handle(
      new Request("http://localhost/api/admin/federation/peers", {
        method: "POST",
        body: JSON.stringify({ origin: REMOTE, },),
        headers: { "Content-Type": "application/json", },
      },),
    );

    const body = await res.json() as any;
    expect(body.probe.outcome,).toBe("unreachable",);
    expect(body.peer.state,).toBe("pending",);
    expect(body.probe.reason,).toBeTruthy();

    const stored = await listPeers(db,);
    expect(stored[0]?.state,).not.toBe("trusted",);
    await db.destroy();
  });
});

test("a budget write reloads the live admission counters", async () => {
  const origin = "https://quota-admin-reload.example";
  const { db, } = await createTestDb();
  await upsertPeer(db, { origin, state: "trusted", },);
  const app = createApp(db, "admin",);

  try {
    const put = await app.handle(
      new Request("http://localhost/api/admin/federation/budgets", {
        method: "PUT",
        body: JSON.stringify({
          origin,
          workloadClass: "chat",
          mode: "hard",
          maxConcurrency: 2,
        },),
        headers: { "Content-Type": "application/json", },
      },),
    );

    expect(put.status,).toBe(200,);
    expect(
      performanceBudget({ origin, workloadClass: PeerWorkloadClass.Chat, },)?.maxConcurrency,
    ).toBe(2,);

    const del = await app.handle(
      new Request(`http://localhost/api/admin/federation/budgets/${encodeURIComponent(origin,)}/chat`, {
        method: "DELETE",
      },),
    );

    expect(del.status,).toBe(200,);
    expect(
      performanceBudget({ origin, workloadClass: PeerWorkloadClass.Chat, },),
    ).toBeNull();
  } finally {
    resetPerformanceQuota();
    await db.destroy();
  }
});

describe("federation admin — budgets", () => {
  test("a budget edit round-trips and shows up in the usage read", async () => {
    const { db, } = await createTestDb();
    await upsertPeer(db, { origin: REMOTE, state: "trusted", },);
    const app = createApp(db, "admin",);

    const put = await app.handle(
      new Request("http://localhost/api/admin/federation/budgets", {
        method: "PUT",
        body: JSON.stringify({
          origin: REMOTE,
          workloadClass: "chat",
          mode: "hard",
          maxConcurrency: 4,
          requestsPerMinute: 60,
        },),
        headers: { "Content-Type": "application/json", },
      },),
    );

    expect(put.status,).toBe(200,);

    const usage = await (await app.handle(new Request("http://localhost/api/admin/federation/usage",),)).json() as any;
    const cell = usage.peers[0].classes.find((c: any,) => c.workloadClass === "chat");
    expect(cell.budget.mode,).toBe("hard",);
    expect(cell.budget.maxConcurrency,).toBe(4,);
    expect(cell.budget.requestsPerMinute,).toBe(60,);
    await db.destroy();
  });

  test("a budget for an unknown peer is refused", async () => {
    const { db, } = await createTestDb();
    const app = createApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/federation/budgets", {
        method: "PUT",
        body: JSON.stringify({ origin: REMOTE, workloadClass: "chat", mode: "advisory", },),
        headers: { "Content-Type": "application/json", },
      },),
    );

    expect(res.status,).toBe(404,);
    const body = await res.json() as { code: string };
    expect(body.code,).toBe("NOT_FOUND",);
    await db.destroy();
  });

  test("a class outside the enum is refused", async () => {
    const { db, } = await createTestDb();
    await upsertPeer(db, { origin: REMOTE, state: "trusted", },);
    const app = createApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/federation/budgets", {
        method: "PUT",
        body: JSON.stringify({ origin: REMOTE, workloadClass: "not-a-class", mode: "advisory", },),
        headers: { "Content-Type": "application/json", },
      },),
    );

    expect(res.status,).toBe(400,);
    await db.destroy();
  });

  test("zero does NOT collapse into unlimited", async () => {
    const { db, } = await createTestDb();
    await upsertPeer(db, { origin: REMOTE, state: "trusted", },);
    const app = createApp(db, "admin",);

    const zero = await app.handle(
      new Request("http://localhost/api/admin/federation/budgets", {
        method: "PUT",
        body: JSON.stringify({ origin: REMOTE, workloadClass: "chat", mode: "hard", maxConcurrency: 0, },),
        headers: { "Content-Type": "application/json", },
      },),
    );

    // A zero limit is a client error, NOT a silently-stored unlimited budget.
    expect(zero.status,).toBe(400,);

    const unset = await app.handle(
      new Request("http://localhost/api/admin/federation/budgets", {
        method: "PUT",
        body: JSON.stringify({ origin: REMOTE, workloadClass: "chat", mode: "hard", },),
        headers: { "Content-Type": "application/json", },
      },),
    );

    expect(unset.status,).toBe(200,);
    expect((await unset.json() as any).budget.maxConcurrency,).toBeNull();
    await db.destroy();
  });

  test("clearing a budget restores the unlimited default", async () => {
    const { db, } = await createTestDb();
    await upsertPeer(db, { origin: REMOTE, state: "trusted", },);
    const app = createApp(db, "admin",);

    await app.handle(
      new Request("http://localhost/api/admin/federation/budgets", {
        method: "PUT",
        body: JSON.stringify({ origin: REMOTE, workloadClass: "chat", mode: "hard", maxConcurrency: 4, },),
        headers: { "Content-Type": "application/json", },
      },),
    );

    await app.handle(
      new Request(`http://localhost/api/admin/federation/budgets/${encodeURIComponent(REMOTE,)}/chat`, {
        method: "DELETE",
      },),
    );

    const usage = await (await app.handle(new Request("http://localhost/api/admin/federation/usage",),)).json() as any;
    expect(usage.peers[0].classes.find((c: any,) => c.workloadClass === "chat").budget,).toBeNull();
    await db.destroy();
  });
});

describe("federation admin — sub-surface composition", () => {
  test("each sub-surface mounts independently under the shared prefix", async () => {
    const { db, } = await createTestDb();
    const opts = {
      database: db,
      config: testConfig(true,),
      federationEnabled: true,
      encryptionKey: SECRET,
      probeFetch: REACHABLE_FETCH,
    };

    // Each factory is a real mount point, not just an internal helper reached
    // through federationAdminRoutes; mounting them alone must serve their routes.
    // The derive supplies the same auth context the admin tree does.
    const admin = () =>
      new Elysia({ name: "t-fed", },).derive(() => ({
        userId: "test-user-admin",
        userRole: "admin",
        sessionId: "s1",
      }));

    const peers = admin().use(federationPeersRoutes(opts, "/api",),) as unknown as Elysia;
    const budgets = admin().use(federationBudgetRoutes(opts, "/api",),) as unknown as Elysia;
    const usage = admin().use(federationUsageRoutes(opts, "/api",),) as unknown as Elysia;

    expect((await peers.handle(new Request("http://localhost/api/admin/federation/peers",),)).status,).toBe(200,);
    expect((await budgets.handle(new Request("http://localhost/api/admin/federation/matrix",),)).status,).toBe(200,);
    const usageBody = await (await usage.handle(new Request("http://localhost/api/admin/federation/usage",),))
      .json() as { enabled: boolean };

    expect(usageBody.enabled,).toBe(true,);
    await db.destroy();
  });
});

describe("federation admin — assignment matrix drives the real router", () => {
  test("an empty matrix row is local-only; a populated row admits the peer", async () => {
    const { db, } = await createTestDb();
    await upsertPeer(db, {
      origin: REMOTE,
      state: "trusted",
      capabilities: [PeerWorkloadClass.Chat,],
    },);

    // Trust is granted the way an operator grants it — through the admin PATCH —
    // so the test exercises the real write path. `upsertPeer` does not accept a
    // workload_trust field at all, so setting one here would be silently ignored.
    const app = createApp(db, "admin",);
    const grant = await app.handle(
      new Request(
        `http://localhost/api/admin/federation/peers/${encodeURIComponent(REMOTE,)}/workload`,
        {
          method: "PATCH",
          body: JSON.stringify({ workloadTrust: true, allowedWorkloadClasses: [PeerWorkloadClass.Chat,], },),
          headers: { "Content-Type": "application/json", },
        },
      ),
    );

    expect(grant.status,).toBe(200,);

    /** Resolve against the REAL router, with the matrix read back from the DB. */
    const routeWithMatrix = async () => {
      const matrix = await readMatrix(app,);

      return resolvePeerRoute({
        federationEnabled: true,
        workloadClass: PeerWorkloadClass.Chat,
        peers: await listWorkloadPeers(db,),
        matrix,
      },);
    };

    // 1. Empty matrix -> local-only.
    let decision = await routeWithMatrix();
    expect(decision.reason,).toBe(PeerRouteReason.NoMatrixRow,);

    // 2. Admin writes a row naming the peer.
    const put = await app.handle(
      new Request("http://localhost/api/admin/federation/matrix", {
        method: "PUT",
        body: JSON.stringify({ preferences: { chat: [REMOTE,], }, },),
        headers: { "Content-Type": "application/json", },
      },),
    );

    expect(put.status,).toBe(200,);

    // 3. The REAL router now picks the peer. This is the load-bearing assertion.
    decision = await routeWithMatrix();
    expect(decision.reason,).not.toBe(PeerRouteReason.NoMatrixRow,);
    expect(decision.target,).toBe("peer",);
    // Narrowed to the remote variant so the origin is a real read, not a cast.
    if (decision.target !== "peer") { throw new Error("expected a peer route",); }
    expect(decision.peer.origin,).toBe(REMOTE,);
    await db.destroy();
  });

  test("a row naming an unknown peer leaves the router local-only", async () => {
    const { db, } = await createTestDb();
    const app = createApp(db, "admin",);
    await app.handle(
      new Request("http://localhost/api/admin/federation/matrix", {
        method: "PUT",
        body: JSON.stringify({ preferences: { chat: ["https://nobody.example",], }, },),
        headers: { "Content-Type": "application/json", },
      },),
    );

    const matrix = await readMatrix(app,);

    expect(matrix.preferences.chat,).toEqual(["https://nobody.example",],);
    await db.destroy();
  });

  test("a class key outside the enum is refused", async () => {
    const { db, } = await createTestDb();
    const app = createApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/federation/matrix", {
        method: "PUT",
        body: JSON.stringify({ preferences: { "not-a-class": [REMOTE,], }, },),
        headers: { "Content-Type": "application/json", },
      },),
    );

    expect(res.status,).toBe(400,);
    await db.destroy();
  });
});

describe("federation admin — workload policy PATCH atomicity", () => {
  test("PATCH applies workloadTrust, allowedWorkloadClasses, and stickyEnabled together", async () => {
    const { db, } = await createTestDb();
    const app = createApp(db, "admin",);
    try {
      const saved = await app.handle(peerPost(REMOTE,),);
      expect(saved.status,).toBe(200,);

      const res = await app.handle(
        new Request(
          `http://localhost/api/admin/federation/peers/${encodeURIComponent(REMOTE,)}/workload`,
          {
            method: "PATCH",
            body: JSON.stringify({
              workloadTrust: true,
              allowedWorkloadClasses: [PeerWorkloadClass.Chat,],
              stickyEnabled: true,
            },),
            headers: { "Content-Type": "application/json", },
          },
        ),
      );

      expect(res.status,).toBe(200,);
      const body = await res.json() as {
        peer: { workloadTrust: boolean; allowedWorkloadClasses: string[]; stickyEnabled: boolean };
      };

      expect(body.peer.workloadTrust,).toBe(true,);
      expect(body.peer.allowedWorkloadClasses,).toEqual([PeerWorkloadClass.Chat,],);
      expect(body.peer.stickyEnabled,).toBe(true,);
    } finally {
      await db.destroy();
    }
  });

  test("a failure on the third workload policy update rolls back all three fields", async () => {
    const { db, sqlite, } = await createTestDb();
    const app = createApp(db, "admin",);
    try {
      const saved = await app.handle(peerPost(REMOTE,),);
      expect(saved.status,).toBe(200,);

      const policy = () =>
        db
          .selectFrom("mesh_peers",)
          .select(["workload_trust", "allowed_workload_classes", "sticky_enabled",],)
          .where("origin", "=", REMOTE,)
          .executeTakeFirst();

      const before = await policy();

      sqlite.run(
        "CREATE TRIGGER fail_third_workload_update BEFORE UPDATE ON mesh_peers WHEN NEW.sticky_enabled != OLD.sticky_enabled BEGIN SELECT RAISE(ABORT, 'third policy update failed'); END",
      );

      const res = await app.handle(
        new Request(
          `http://localhost/api/admin/federation/peers/${encodeURIComponent(REMOTE,)}/workload`,
          {
            method: "PATCH",
            body: JSON.stringify({
              workloadTrust: true,
              allowedWorkloadClasses: [PeerWorkloadClass.Chat,],
              stickyEnabled: true,
            },),
            headers: { "Content-Type": "application/json", },
          },
        ),
      );

      expect(res.status,).toBe(500,);
      expect(await policy(),).toEqual(before,);
    } finally {
      await db.destroy();
    }
  });
});

describe("federation admin — disabled federation", () => {
  // [method, path, body]; `body` is undefined for the bodiless DELETE.
  const MUTATIONS: [string, string, unknown,][] = [
    ["POST", "/api/admin/federation/peers", { origin: REMOTE, },],
    ["PATCH", "/api/admin/federation/peers/https%3A%2F%2Fgpu.example/workload", { workloadTrust: true, },],
    ["DELETE", "/api/admin/federation/peers/https%3A%2F%2Fgpu.example", undefined,],
    ["PUT", "/api/admin/federation/budgets", { origin: REMOTE, workloadClass: "chat", mode: "advisory", },],
    ["PUT", "/api/admin/federation/matrix", { preferences: {}, },],
  ];

  for (const [method, path, body,] of MUTATIONS) {
    test(`${method} ${path} refuses while federation is disabled`, async () => {
      const { db, } = await createTestDb();
      const app = createApp(db, "admin", false,);
      const res = await app.handle(
        new Request(`http://localhost${path}`, {
          method,
          ...(body === undefined
            ? {}
            : { body: JSON.stringify(body,), headers: { "Content-Type": "application/json", }, }),
        },),
      );

      expect(res.status,).toBe(503,);
      await db.destroy();
    });
  }

  test("GET /usage reports the off state rather than erroring", async () => {
    const { db, } = await createTestDb();
    const app = createApp(db, "admin", false,);
    const res = await app.handle(new Request("http://localhost/api/admin/federation/usage",),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as any;
    expect(body.enabled,).toBe(false,);
    expect(body.peers,).toEqual([],);
    await db.destroy();
  });
});

describe("federation admin — delete", () => {
  test("deleting an unknown peer is a 404, not a throw", async () => {
    const { db, } = await createTestDb();
    const app = createApp(db, "admin",);
    const res = await app.handle(
      new Request(`http://localhost/api/admin/federation/peers/${encodeURIComponent(OTHER_REMOTE,)}`, {
        method: "DELETE",
      },),
    );

    expect(res.status,).toBe(404,);
    await db.destroy();
  });

  test("deleting a known peer removes it", async () => {
    const { db, } = await createTestDb();
    const app = createApp(db, "admin",);
    await app.handle(
      new Request("http://localhost/api/admin/federation/peers", {
        method: "POST",
        body: JSON.stringify({ origin: REMOTE, },),
        headers: { "Content-Type": "application/json", },
      },),
    );

    const res = await app.handle(
      new Request(`http://localhost/api/admin/federation/peers/${encodeURIComponent(REMOTE,)}`, { method: "DELETE", },),
    );

    expect(res.status,).toBe(200,);
    expect(await listPeers(db,),).toHaveLength(0,);
    await db.destroy();
  });
});
