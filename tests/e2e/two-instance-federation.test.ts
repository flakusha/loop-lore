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

import { ensureTlsCerts, } from "@/config/cert";
import { resolveInstancePath, } from "@/config/instance-path";
import type { Config, FederationConfig, FederationPeerTrustConfig, } from "@/config/schema";
import { resolveDbPath, resolveInstanceDir, } from "@/config/state-dir";
import type { Db, } from "@/db";
import { PeerAuthMode, PeerWorkloadClass, } from "@/db/enums";
import { bootstrapPeersFromConfig, } from "@/federation/bootstrap-peers";
import { setPeerState, } from "@/federation/coordinator";
import { createMeshEncryption, } from "@/federation/encryption";
import { fanOutContent, } from "@/federation/fan-out";
import { meshReserveProof, } from "@/federation/mesh-proof";
import { fetchPeerAdvertisement, postPeerJson, } from "@/federation/peer-fetch";
import { savePeerWorkload, } from "@/federation/peer-registry";
import { runPeerWorkload, } from "@/federation/peer-work-client";
import type { PeerWorkRunRequest, } from "@/federation/peer-work-wire";
import { spkiPinFromDer, verifyPeerPin, } from "@/federation/spki-pin";
import { registerProvider, unregisterProvider, } from "@/generation/providers/registry";
import { applyCsrfPlugin, } from "@/middleware/csrf-plugin";
import { requestIdMiddleware, } from "@/middleware/request-id";
import { federationRoutes, } from "@/routes/federation";
import { createTestDb, destroyTestDb, type TestDb, } from "@/test-utils/create-test-db";
import { MockLLMProvider, } from "@/test-utils/mock-provider";
import { afterAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import { X509Certificate, } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";

const PSK = "two-instance-federation-psk";
const CSRF_SECRET = "two-instance-csrf-secret-at-least-32-chars";
const CONTENT_ID = "round-trip-content";
const PEER_WORK_PROVIDER = "tls-peer-llm";
const PEER_WORK_TOKEN = "two-instance-tls-work-token";
const PEER_WORK_ENCRYPTION_KEY = "two-instance-byok-encryption-key";
interface Instance {
  slug: string;
  origin: string;
  port: number;
  /** Per-peer CA bundle and SPKI pin for this instance, when TLS is enabled. */
  trust: FederationPeerTrustConfig | undefined;
  config: Config;
  fixture: TestDb;
  paths: {
    instanceDir: string;
    dbPath: string;
    uploadsDir: string;
    certPath: string;
    keyPath: string;
  };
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
function appFor(config: Config, database: Db,) {
  const app = new Elysia()
    .derive(requestIdMiddleware(),)
    .derive(() => ({ sessionId: null, }));

  applyCsrfPlugin(app, { secret: CSRF_SECRET, enabled: true, meshPsk: PSK, },);
  app.use(federationRoutes({ config, database, },),);
  return app;
}

/**
 * Boot one instance with its own XDG state root and slug. `secure` provisions
 * per-instance self-signed certs and serves federation over TLS only — no
 * plaintext listener is opened for that instance.
 * @param slug Instance slug
 * @param peerOrigin The other instance's origin
 * @param secure Boot with an HTTPS listener and per-instance certs
 * @param workloadClasses Classes this instance declares for peer work
 * @returns Booted instance
 */
async function boot(
  slug: string,
  peerOrigin: () => string,
  secure: boolean = false,
  workloadClasses: PeerWorkloadClass[] = [],
): Promise<Instance> {
  const fixture = await createTestDb();
  const federation: FederationConfig = {
    enabled: true,
    nodeRole: "instance",
    seeds: [],
    peers: [],
    meshPsk: PSK,
    duplication: { mode: "trusted", peers: [], },
    workloadOffload: { classes: workloadClasses, },
  };

  const env = {
    XDG_STATE_HOME: join(root, slug, "xdg",),
    LOOP_LORE_INSTANCE: slug,
    // Named instances are stable regardless of the ephemeral listener port.
    PORT: "0",
  };

  const serverBind = { host: "127.0.0.1", port: 0, };
  const instanceDir = resolveInstanceDir(env, serverBind,);
  const paths = {
    instanceDir,
    dbPath: resolveDbPath(env, serverBind,),
    uploadsDir: resolveInstancePath("uploads", { instanceDir, },),
    certPath: resolveInstancePath("certs/cert.pem", { instanceDir, },),
    keyPath: resolveInstancePath("certs/key.pem", { instanceDir, },),
  };

  let tls: { key: ReturnType<typeof Bun.file>; cert: ReturnType<typeof Bun.file> } | undefined;
  let trust: FederationPeerTrustConfig | undefined;
  if (secure) {
    const files = ensureTlsCerts(
      { key: paths.keyPath, cert: paths.certPath, },
      { instanceDir, },
    );

    if (files === null) { throw new Error(`TLS certs unavailable for ${slug}`,); }
    const certPem = readFileSync(files.cert, "utf8",);
    trust = {
      caBundle: certPem,
      spkiPins: [spkiPinFromDer(new X509Certificate(certPem,).raw,),],
    };

    tls = { key: Bun.file(files.key,), cert: Bun.file(files.cert,), };
  }

  const config = {
    server: {
      host: "127.0.0.1",
      port: 0,
      // The shipped HTTPS knob stays at its default: an ephemeral TLS port.
      httpsPort: 0,
      tls: secure ? { key: paths.keyPath, cert: paths.certPath, } : undefined,
      trustProxy: true,
    },
    auth: { registrationOpen: false, required: false, jwtSecret: "two-instance-jwt-secret", },
    byoKey: { enabled: true, encryptionKey: "two-instance-byok-encryption-key", },
    federation,
  } as unknown as Config;

  const app = appFor(config, fixture.db as Db,);
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    ...(tls === undefined ? {} : { tls, }),
    fetch: (request,) => app.handle(request,),
  },);

  const origin = `${secure ? "https" : "http"}://127.0.0.1:${server.port}`;
  config.server.publicOrigin = origin;
  federation.peers = [{ origin: peerOrigin(), ...(trust === undefined ? {} : { trust, }), },];
  await bootstrapPeersFromConfig({ database: fixture.db as Db, config, },);

  const instance: Instance = {
    slug,
    origin,
    port: server.port ?? 0,
    trust,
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

describe("two HTTPS instances over one federated mesh", () => {
  test("per-instance certs, mesh reserve/deliver and SPKI pin over HTTPS", async () => {
    let betaOrigin = "";
    const alpha = await boot("alpha-tls", () => betaOrigin, true,);
    const beta = await boot("beta-tls", () => alpha.origin, true,);
    betaOrigin = beta.origin;
    alpha.config.federation.peers = [{ origin: beta.origin, trust: beta.trust, },];
    await bootstrapPeersFromConfig({ database: alpha.fixture.db as Db, config: alpha.config, },);

    expect(alpha.origin,).toMatch(/^https:\/\//,);
    expect(beta.origin,).toMatch(/^https:\/\//,);
    expect(alpha.origin,).not.toBe(beta.origin,);
    expect(alpha.paths.certPath,).not.toBe(beta.paths.certPath,);
    expect(alpha.trust?.caBundle,).not.toBe(beta.trust?.caBundle,);

    // Per-peer CA bundle plus SPKI pin, both derived from that peer's cert.
    const advertisement = await fetchPeerAdvertisement(
      `${beta.origin}/api/instance-state`,
      beta.trust,
    );

    expect(advertisement.ok,).toBe(true,);
    expect(advertisement.status,).toBe(200,);
    expect(await verifyPeerPin(beta.origin, beta.trust?.spkiPins ?? [],),).toBe("matched",);
    expect(await verifyPeerPin(beta.origin, alpha.trust?.spkiPins ?? [],),).toBe("mismatched",);

    const post = (url: string, body: unknown,) => postPeerJson(url, body, beta.trust, 5_000, PSK,);
    const result = await fanOutContent(
      alpha.fixture.db as Db,
      post,
      alpha.origin,
      { mode: "trusted", peers: [], },
      createMeshEncryption(PSK,),
      { id: CONTENT_ID, kind: "blob", content: "hello TLS mesh", },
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

    // The self-signed leaf is refused without its per-peer CA bundle.
    const untrustedBody = {
      senderOrigin: alpha.origin,
      contentHash: "tls-untrusted",
      sizeBytes: 4,
      contentType: "blob",
      proof: await meshReserveProof(PSK, {
        senderOrigin: alpha.origin,
        contentHash: "tls-untrusted",
        sizeBytes: 4,
        contentType: "blob",
      },),
    };

    const untrusted = await postPeerJson(
      `${beta.origin}/api/mesh-reserve`,
      untrustedBody,
      undefined,
      5_000,
      PSK,
    );

    expect(untrusted.ok,).toBe(false,);
    expect(untrusted.status,).toBe(0,);

    // No plaintext listener carries the federation traffic.
    let plaintext = false;
    try {
      await fetch(`http://127.0.0.1:${beta.port}/api/instance-state`,);
    } catch {
      plaintext = true;
    }

    expect(plaintext,).toBe(true,);
  }, 30_000,);

  test("peer-work dispatch over HTTPS with a per-peer CA and SPKI pin", async () => {
    let betaOrigin = "";
    const alpha = await boot("alpha-work-tls", () => betaOrigin, true, [PeerWorkloadClass.Chat,],);
    // Beta registers the caller via savePeerWorkload below, so no bootstrap peer here.
    const beta = await boot("beta-work-tls", () => "https://127.0.0.1:1", true, [PeerWorkloadClass.Chat,],);
    betaOrigin = beta.origin;
    registerProvider(PEER_WORK_PROVIDER, new MockLLMProvider(),);
    try {
      await savePeerWorkload(beta.fixture.db as Db, {
        origin: alpha.origin,
        encryptionKey: PEER_WORK_ENCRYPTION_KEY,
        displayName: "alpha-over-tls",
        // Loopback origins derive host-local auth; the wire stays TLS with a per-peer CA and pin.
        authMode: PeerAuthMode.HostLocal,
        sharedToken: PEER_WORK_TOKEN,
        workloadTrust: true,
        allowedWorkloadClasses: [PeerWorkloadClass.Chat,],
      },);

      await setPeerState(beta.fixture.db as Db, alpha.origin, "trusted",);

      const request: PeerWorkRunRequest = {
        workloadClass: PeerWorkloadClass.Chat,
        assignmentKey: "tls-assignment-key",
        provider: PEER_WORK_PROVIDER,
        model: "mock-model",
        messages: [{ role: "user", content: "hello over TLS", },],
        params: { temperature: 0.2, maxTokens: 64, },
      };

      const attempt = await runPeerWorkload({
        callerOrigin: alpha.origin,
        peer: { origin: beta.origin, },
        request,
        bearer: PEER_WORK_TOKEN,
        trust: beta.trust,
      },);

      expect(
        attempt.ok ? attempt.response.content : `${attempt.failure.code}: ${attempt.failure.message}`,
      ).toBe("Mock streamed response",);

      const untrusted = await runPeerWorkload({
        callerOrigin: alpha.origin,
        peer: { origin: beta.origin, },
        request,
        bearer: PEER_WORK_TOKEN,
        trust: undefined,
      },);

      expect(untrusted.ok,).toBe(false,);
    } finally {
      unregisterProvider(PEER_WORK_PROVIDER,);
    }
  }, 30_000,);
});
