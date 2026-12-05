// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Two real loop-lore HTTP instances on ephemeral loopback ports, each with
 * its own XDG state root, instance slug, migrated DB and production mesh /
 * CSRF middleware. The federated round trip goes over a real socket through
 * `postPeerJson` -> reserve -> seal -> deliver, and is asserted against the
 * receiver's database. This is the harness the bare `federationRoutes`
 * suite cannot provide: CSRF is ENABLED here.
 */

import { resolveInstancePath, } from "@/config/instance-path";
import type { Config, FederationConfig, } from "@/config/schema";
import { resolveDbPath, resolveInstanceDir, } from "@/config/state-dir";
import type { Db, } from "@/db";
import { bootstrapPeersFromConfig, } from "@/federation/bootstrap-peers";
import { createMeshEncryption, } from "@/federation/encryption";
import { fanOutContent, } from "@/federation/fan-out";
import { meshReserveProof, } from "@/federation/mesh-proof";
import { postPeerJson, } from "@/federation/peer-fetch";
import { applyCsrfPlugin, } from "@/middleware/csrf-plugin";
import { requestIdMiddleware, } from "@/middleware/request-id";
import { federationRoutes, } from "@/routes/federation";
import { createTestDb, destroyTestDb, type TestDb, } from "@/test-utils/create-test-db";
import { afterAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import { mkdtempSync, rmSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";

const PSK = "two-instance-federation-psk";
const CSRF_SECRET = "two-instance-csrf-secret-at-least-32-chars";
const CONTENT_ID = "round-trip-content";

interface Instance {
  slug: string;
  origin: string;
  config: Config;
  fixture: TestDb;
  paths: { instanceDir: string; dbPath: string; uploadsDir: string; certPath: string };
  close: () => Promise<void>;
}

const booted: Instance[] = [];
const root = mkdtempSync(join(tmpdir(), "loop-lore-two-instance-",),);
const originalNoProxy = process.env.NO_PROXY;

afterAll(async () => {
  for (const instance of booted.splice(0,)) { await instance.close(); }
  if (originalNoProxy === undefined) { delete process.env.NO_PROXY; }
  else { process.env.NO_PROXY = originalNoProxy; }

  rmSync(root, { recursive: true, force: true, },);
},);

process.env.NO_PROXY = process.env.NO_PROXY
  ? `${process.env.NO_PROXY},127.0.0.1,localhost`
  : "127.0.0.1,localhost";

/**
 * Compose the production federation mount behind the production CSRF plugin.
 * @param config Per-instance config
 * @param database Per-instance database
 * @returns Elysia app with CSRF enabled
 */
function appFor(config: Config, database: Db,): Elysia {
  const app = new Elysia()
    .derive(requestIdMiddleware(),)
    .derive(() => ({ sessionId: null, }));

  applyCsrfPlugin(app, { secret: CSRF_SECRET, enabled: true, meshPsk: PSK, },);
  app.use(federationRoutes({ config, database, },),);
  return app;
}

/**
 * Boot one instance with its own XDG state root and slug.
 * @param slug Instance slug
 * @param peerOrigin The other instance's origin
 * @returns Booted instance
 */
async function boot(slug: string, peerOrigin: () => string,): Promise<Instance> {
  const fixture = await createTestDb();
  const federation: FederationConfig = {
    enabled: true,
    nodeRole: "instance",
    seeds: [],
    peers: [],
    meshPsk: PSK,
    duplication: { mode: "trusted", peers: [], },
    workloadOffload: { classes: [], },
  };

  const config = {
    server: { host: "127.0.0.1", port: 0, tls: undefined, trustProxy: true, },
    auth: { registrationOpen: false, required: false, jwtSecret: "two-instance-jwt-secret", },
    byoKey: { enabled: true, encryptionKey: "two-instance-byok-encryption-key", },
    federation,
  } as unknown as Config;

  const app = appFor(config, fixture.db as Db,);
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request,) => app.handle(request,), },);
  const origin = `http://127.0.0.1:${server.port}`;
  config.server.publicOrigin = origin;
  federation.peers = [{ origin: peerOrigin(), },];
  await bootstrapPeersFromConfig({ database: fixture.db as Db, config, },);

  const env = {
    XDG_STATE_HOME: join(root, slug, "xdg",),
    LOOP_LORE_INSTANCE: slug,
    PORT: String(server.port,),
  };

  const serverBind = { host: "127.0.0.1", port: server.port, };
  const instanceDir = resolveInstanceDir(env, serverBind,);
  const paths = {
    instanceDir,
    dbPath: resolveDbPath(env, serverBind,),
    uploadsDir: resolveInstancePath("uploads", { instanceDir, },),
    certPath: resolveInstancePath("certs/cert.pem", { instanceDir, },),
  };

  const instance: Instance = {
    slug,
    origin,
    config,
    fixture,
    paths,
    close: async () => {
      await server.stop(true,);
      await destroyTestDb(fixture,);
    },
  };

  booted.push(instance,);
  return instance;
}

/**
 * @param origin Instance origin
 * @param path API path
 * @returns GET response
 */
function get(origin: string, path: string,): Promise<Response> {
  return fetch(`${origin}${path}`,);
}

describe("two real instances over one federated mesh", () => {
  test("both boot healthy and migrated with isolated per-instance state", async () => {
    let betaOrigin = "";
    const alpha = await boot("alpha", () => betaOrigin,);
    const beta = await boot("beta", () => alpha.origin,);
    betaOrigin = beta.origin;
    // Re-run bootstrap now that both origins are known: each trusts the other.
    alpha.config.federation.peers = [{ origin: beta.origin, },];
    await bootstrapPeersFromConfig({ database: alpha.fixture.db as Db, config: alpha.config, },);

    expect(alpha.origin,).not.toBe(beta.origin,);
    for (const instance of [alpha, beta,]) {
      const state = await get(instance.origin, "/api/instance-state",);
      expect(state.status,).toBe(200,);
      expect((await state.json() as { nodeRole: string }).nodeRole,).toBe("instance",);
      const tables = instance.fixture.sqlite.query(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'mesh_peers'",
      ).all();

      expect(tables.length,).toBe(1,);
    }

    expect(alpha.slug,).not.toBe(beta.slug,);
    for (const key of ["instanceDir", "dbPath", "uploadsDir", "certPath",] as const) {
      expect(alpha.paths[key],).not.toBe(beta.paths[key],);
    }

    const peers = await (alpha.fixture.db as Db)
      .selectFrom("mesh_peers",).select("origin",).execute();

    expect(peers.map((row,) => row.origin),).toContain(beta.origin,);
  });

  test("CSRF on: authenticated peer POST reaches the handler, anonymous POST is refused", async () => {
    let betaOrigin = "";
    const alpha = await boot("alpha-csrf", () => betaOrigin,);
    const beta = await boot("beta-csrf", () => alpha.origin,);
    betaOrigin = beta.origin;
    alpha.config.federation.peers = [{ origin: beta.origin, },];
    await bootstrapPeersFromConfig({ database: alpha.fixture.db as Db, config: alpha.config, },);

    const body = {
      senderOrigin: alpha.origin,
      contentHash: "hash-csrf",
      sizeBytes: 4,
      contentType: "blob",
      proof: await meshReserveProof(PSK, {
        senderOrigin: alpha.origin,
        contentHash: "hash-csrf",
        sizeBytes: 4,
        contentType: "blob",
      },),
    };

    const anonymous = await fetch(`${beta.origin}/api/mesh-reserve`, {
      method: "POST",
      headers: { "content-type": "application/json", },
      body: JSON.stringify(body,),
    },);

    expect(anonymous.status,).toBe(403,);

    const authenticated = await postPeerJson(`${beta.origin}/api/mesh-reserve`, body, undefined, 5_000, PSK,);
    expect(authenticated.status,).toBe(200,);
  });

  test("one federated round trip stores the payload on the peer", async () => {
    let betaOrigin = "";
    const alpha = await boot("alpha-mesh", () => betaOrigin,);
    const beta = await boot("beta-mesh", () => alpha.origin,);
    betaOrigin = beta.origin;
    alpha.config.federation.peers = [{ origin: beta.origin, },];
    await bootstrapPeersFromConfig({ database: alpha.fixture.db as Db, config: alpha.config, },);

    const post = (url: string, body: unknown,) => postPeerJson(url, body, undefined, 5_000, PSK,);
    const result = await fanOutContent(
      alpha.fixture.db as Db,
      post,
      alpha.origin,
      { mode: "trusted", peers: [], },
      createMeshEncryption(PSK,),
      { id: CONTENT_ID, kind: "blob", content: "hello mesh", },
      { meshPsk: PSK, },
    );

    expect(result.failed,).toEqual([],);
    expect(result.stored,).toContain(beta.origin,);
    const delivered = await (beta.fixture.db as Db)
      .selectFrom("mesh_deliveries",)
      .select(["origin", "content_hash",],)
      .where("content_id", "=", CONTENT_ID,)
      .executeTakeFirst();

    expect(delivered?.origin,).toBe(alpha.origin,);
  });
});
