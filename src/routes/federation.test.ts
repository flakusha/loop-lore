// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for federation discovery + instance-state endpoints.
 *
 * All routes are opt-in via `config.federation.enabled` (default false). When
 * disabled, all federation routes return 404. When enabled, NodeInfo 2.1,
 * well-known discovery, and instance-state are served with no secret leakage.
 */
import { afterEach, describe, expect, test, } from "bun:test";
import { getHealthCache, } from "../admin/provider-health";
import { resetAdvertisedBindForTests, setAdvertisedBind, } from "../config/advertised-bind";
import { APP_NAME, APP_VERSION, } from "../config/constants";
import type { Config, FederationConfig, } from "../config/schema";
import { initSmk, } from "../crypto/smk";
import type { Db, } from "../db";
import { PeerWorkloadClass, } from "../db/enums";
import { pskCipher, } from "../federation/cipher";
import { upsertPeer, } from "../federation/coordinator";
import { sealContent, } from "../federation/envelope";
import { meshReserveProof, } from "../federation/mesh-proof";
import { createTestDb, } from "../test-utils/create-test-db";
import { federationRoutes, } from "./federation";

const ROUTE_PSK = "route-test-psk";
const routeCipher = pskCipher(ROUTE_PSK,);

function configWith(federation: Partial<FederationConfig>,): Config {
  const fed: FederationConfig = {
    enabled: federation.enabled ?? false,
    seeds: federation.seeds ?? [],
    peers: federation.peers ?? [],
    meshPsk: federation.meshPsk ?? "",
    duplication: federation.duplication ?? { mode: "trusted", peers: [], },
    workloadOffload: federation.workloadOffload,
  };

  return {
    server: { host: "localhost", port: 3000, tls: undefined, },
    auth: { registrationOpen: false, },
    federation: fed,
  } as unknown as Config;
}

const FED_ENABLED = configWith({ enabled: true, },);

/** Shared migrated db for route tests (distinct content ids per test). */
let sharedDb: Db | null = null;
async function dbFor(): Promise<Db> {
  sharedDb ??= (await createTestDb()).db;
  return sharedDb;
}

/** @param config */
async function appFor(config: Config,) {
  return federationRoutes({ config, database: await dbFor(), },);
}

const FED_DISABLED = configWith({ enabled: false, },);

describe("federationRoutes — gating", () => {
  test("disabled: /.well-known/nodeinfo returns 404", async () => {
    const app = await appFor(FED_DISABLED,);
    const res = await app.handle(new Request("http://localhost/.well-known/nodeinfo",),);
    expect(res.status,).toBe(404,);
  });

  test("disabled: /nodeinfo/2.1 returns 404", async () => {
    const app = await appFor(FED_DISABLED,);
    const res = await app.handle(new Request("http://localhost/nodeinfo/2.1",),);
    expect(res.status,).toBe(404,);
  });

  test("disabled: /api/instance-state returns 404", async () => {
    const app = await appFor(FED_DISABLED,);
    const res = await app.handle(new Request("http://localhost/api/instance-state",),);
    expect(res.status,).toBe(404,);
  });
});

describe("federationRoutes — NodeInfo 2.1", () => {
  test("/.well-known/nodeinfo links to the NodeInfo document", async () => {
    const app = await appFor(FED_ENABLED,);
    const res = await app.handle(new Request("http://localhost/.well-known/nodeinfo",),);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { links: { rel: string; href: string }[] };
    expect(body.links.length,).toBe(1,);
    const link = body.links[0] ?? { rel: "", href: "", };
    expect(link.rel,).toBe("http://nodeinfo.diaspora.software/ns/schema/2.1",);
    expect(link.href,).toContain("/nodeinfo/2.1",);
  });

  test("publicOrigin overrides the built-in host:port origin", async () => {
    const base = configWith({ enabled: true, },);
    const config = {
      ...base,
      server: { ...base.server, publicOrigin: "https://lore.example.com", },
    } as unknown as Config;

    const app = await appFor(config,);
    const res = await app.handle(new Request("http://localhost/.well-known/nodeinfo",),);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { links: { rel: string; href: string }[] };
    expect(body.links[0]?.href,).toBe("https://lore.example.com/nodeinfo/2.1",);
  });

  test("advertised bind port wins when publicOrigin is unset", async () => {
    setAdvertisedBind({ httpPort: 41234, },);
    const app = await appFor(configWith({ enabled: true, },),);
    const res = await app.handle(new Request("http://localhost/.well-known/nodeinfo",),);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { links: { rel: string; href: string }[] };
    expect(body.links[0]?.href,).toBe("http://localhost:41234/nodeinfo/2.1",);
  });

  test("a bind stored after route construction is still picked up", async () => {
    const app = await appFor(configWith({ enabled: true, },),);
    setAdvertisedBind({ httpPort: 41235, },);
    const res = await app.handle(new Request("http://localhost/.well-known/nodeinfo",),);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { links: { rel: string; href: string }[] };
    expect(body.links[0]?.href,).toBe("http://localhost:41235/nodeinfo/2.1",);
  });

  afterEach(() => {
    resetAdvertisedBindForTests();
  },);

  test("/nodeinfo/2.1 returns valid NodeInfo 2.1 document", async () => {
    const app = await appFor(FED_ENABLED,);
    const res = await app.handle(new Request("http://localhost/nodeinfo/2.1",),);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.version,).toBe("2.1",);
    const software = body.software as { name: string; version: string };
    expect(software.name,).toBe(APP_NAME,);
    expect(software.version,).toBe(APP_VERSION,);
    expect(Array.isArray(body.protocols,),).toBe(true,);
    expect((body.protocols as string[]).includes("activitypub",),).toBe(true,);
    expect(body.openRegistrations,).toBe(false,);
  });

  test("/nodeinfo/2.1 does not leak user counts", async () => {
    const app = await appFor(FED_ENABLED,);
    const res = await app.handle(new Request("http://localhost/nodeinfo/2.1",),);
    const body = (await res.json()) as { usage: { users: unknown } };
    expect(body.usage.users,).toEqual({},);
  });
});

describe("federationRoutes — instance-state", () => {
  // 15000ms: hashing the real repo on the first compute (~10s) exceeds the
  // bun:test default 5000ms timeout. Subsequent tests in this describe hit
  // the per-process memo and complete in <100ms; only the first needs the bump.
  test(
    "/api/instance-state returns versioned instance-state",
    async () => {
      const app = await appFor(FED_ENABLED,);
      const res = await app.handle(new Request("http://localhost/api/instance-state",),);
      expect(res.status,).toBe(200,);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.version,).toBe(1,);
      expect(typeof body.instanceId,).toBe("string",);
      const software = body.software as { name: string; version: string };
      expect(software.name,).toBe(APP_NAME,);
      expect(software.version,).toBe(APP_VERSION,);
      expect(Array.isArray(body.protocols,),).toBe(true,);
      expect(typeof body.uptime,).toBe("number",);
      expect(["ok", "degraded",].includes(body.state as string,),).toBe(true,);
      // buildHash is included as a truncated fingerprint (16 hex chars).
      expect(typeof body.buildHash,).toBe("string",);
      expect((body.buildHash as string).length,).toBe(16,);
    },
    15000,
  );

  // Defensive bump: hits the same handler; runs after the warmed memo path
  // (sub-second) but shares the test suite timeout budget.
  test(
    "/api/instance-state does not leak secrets or user identifiers",
    async () => {
      const app = await appFor(FED_ENABLED,);
      const res = await app.handle(new Request("http://localhost/api/instance-state",),);
      const body = await res.text();
      expect(body,).not.toMatch(/apiKey|password|secret|token|userId|sessionId/i,);
    },
    15000,
  );
});

describe("federationRoutes — coarse state from provider health", () => {
  // Owned resource: provider-health module cache. Seed one uniquely-named
  // entry in place, then restore exact prior contents in finally — no
  // blanket clear, safe under any test ordering.
  const seed = (status: "healthy" | "unreachable",) => {
    const cache = getHealthCache();
    const saved = cache.slice();
    cache.splice(0, cache.length, {
      name: `coarse-${status}-${crypto.randomUUID()}`,
      label: "coarse test",
      status,
      models: [],
      lastChecked: new Date().toISOString(),
    },);

    return () => {
      cache.splice(0, cache.length, ...saved,);
    };
  };

  test("an unhealthy provider advertises degraded", async () => {
    const restore = seed("unreachable",);
    try {
      const app = await appFor(FED_ENABLED,);
      const res = await app.handle(new Request("http://localhost/api/instance-state",),);
      expect(res.status,).toBe(200,);
      expect(((await res.json()) as { state: string }).state,).toBe("degraded",);
    } finally {
      restore();
    }
  }, 15000,);

  test("all-healthy providers advertise ok", async () => {
    const restore = seed("healthy",);
    try {
      const app = await appFor(FED_ENABLED,);
      const res = await app.handle(new Request("http://localhost/api/instance-state",),);
      expect(res.status,).toBe(200,);
      expect(((await res.json()) as { state: string }).state,).toBe("ok",);
    } finally {
      restore();
    }
  }, 15000,);
});

describe("federationRoutes — advertised workload capabilities", () => {
  const OFFLOAD_CONFIG = configWith({
    enabled: true,
    workloadOffload: { classes: [PeerWorkloadClass.Chat, PeerWorkloadClass.Image,], },
  },);

  test("advertises the configured workload classes instead of the old hardcoded []", async () => {
    const app = await appFor(OFFLOAD_CONFIG,);
    const res = await app.handle(new Request("http://localhost/api/instance-state",),);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { capabilities: string[] };
    expect(body.capabilities,).toEqual(["chat", "image",],);
  }, 15000,);

  test("an instance with no workloadOffload config advertises []", async () => {
    const app = await appFor(FED_ENABLED,);
    const res = await app.handle(new Request("http://localhost/api/instance-state",),);
    const body = (await res.json()) as { capabilities: string[] };
    expect(body.capabilities,).toEqual([],);
  }, 15000,);

  test("the advertisement version is unchanged so an older peer still parses", async () => {
    const app = await appFor(OFFLOAD_CONFIG,);
    const res = await app.handle(new Request("http://localhost/api/instance-state",),);
    const body = (await res.json()) as { version: number };
    expect(body.version,).toBe(1,);
  }, 15000,);

  test("advertised classes carry no secret material", async () => {
    const app = await appFor(OFFLOAD_CONFIG,);
    const res = await app.handle(new Request("http://localhost/api/instance-state",),);
    expect(await res.text(),).not.toMatch(/apiKey|password|secret|token|userId|sessionId/i,);
  }, 15000,);
});

describe("federationRoutes — edge cases", () => {
  test("malformed nodeinfo discovery request (wrong Accept) handled gracefully", async () => {
    const app = await appFor(FED_ENABLED,);
    const res = await app.handle(
      new Request("http://localhost/.well-known/nodeinfo", {
        headers: { accept: "text/plain", },
      },),
    );

    expect([200, 406,],).toContain(res.status,);
  });

  test("instance-state: oversize query string does not crash", async () => {
    const app = await appFor(FED_ENABLED,);
    const huge = "x".repeat(8_192,);
    const res = await app.handle(
      new Request(`http://localhost/api/instance-state?garbage=${huge}`,),
    );

    expect([200, 414,],).toContain(res.status,);
  });

  test("nodeinfo ignores unknown query parameters", async () => {
    const app = await appFor(FED_ENABLED,);
    const res = await app.handle(
      new Request("http://localhost/.well-known/nodeinfo?foo=bar&baz=qux",),
    );

    expect(res.status,).toBe(200,);
  });
});

describe("federationRoutes — mesh-deliver", () => {
  const PSK_CONFIG = configWith({ enabled: true, meshPsk: "route-test-psk", },);

  /** @param body */
  async function postDeliver(
    config: Config,
    body: unknown,
  ): Promise<Response> {
    const app = await appFor(config,);
    return app.handle(
      new Request("http://localhost/api/mesh-deliver", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify(body,),
      },),
    );
  }

  /** @param body */
  async function postReserve(
    config: Config,
    body: unknown,
  ): Promise<Response> {
    const app = await appFor(config,);
    return app.handle(
      new Request("http://localhost/api/mesh-reserve", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify(body,),
      },),
    );
  }

  test("disabled federation returns 404", async () => {
    const res = await postDeliver(FED_DISABLED, { id: "x", },);
    expect(res.status,).toBe(404,);
  });

  test("missing PSK returns 503", async () => {
    const res = await postDeliver(FED_ENABLED, { id: "x", },);
    expect(res.status,).toBe(503,);
  });

  test("malformed envelope returns 400", async () => {
    const res = await postDeliver(PSK_CONFIG, { envelope: { id: "x", }, },);
    expect(res.status,).toBe(400,);
  });

  test("non-finite clock envelope returns 400 and stores nothing", async () => {
    const app = await appFor(PSK_CONFIG,);
    const raw = JSON.stringify({
      envelope: {
        id: "inf-clock-route-1",
        origin: "https://a.example",
        clock: 1,
        type: "blob",
        hash: "h",
        size: 1,
        ciphertext: "x",
      },
      reservationId: "r",
    },).replace('"clock":1', '"clock":1e999',);

    const res = await app.handle(
      new Request("http://localhost/api/mesh-deliver", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: raw,
      },),
    );

    expect(res.status,).toBe(400,);

    const db = await dbFor();
    const row = await db.selectFrom("mesh_deliveries",)
      .selectAll()
      .where("content_id", "=", "inf-clock-route-1",)
      .executeTakeFirst();

    expect(row,).toBeUndefined();
  });

  /** Register a trusted peer and hold a reservation for `sizeBytes`. */
  async function reserveFor(
    origin: string,
    sizeBytes: number,
    contentHash = `hash-${origin}-${sizeBytes}`,
  ): Promise<string> {
    const db = await dbFor();
    await upsertPeer(db, { origin, state: "trusted", },);
    const body = {
      senderOrigin: origin,
      contentHash,
      sizeBytes,
    };

    const res = await postReserve(PSK_CONFIG, {
      ...body,
      proof: await meshReserveProof("route-test-psk", body,),
    },);

    expect(res.status,).toBe(200,);
    return (await res.json() as { reservationId: string }).reservationId;
  }

  test("reserve without a PSK proof is rejected (no key issuance to unauthenticated callers)", async () => {
    // Before BUG-mesh-reserve-issues-inbound-content-keys-without-authenticat
    // was fixed this returned 200 and handed out the peer's inbound key.
    const db = await dbFor();
    await upsertPeer(db, { origin: "https://a.example", state: "trusted", },);
    const res = await postReserve(PSK_CONFIG, {
      senderOrigin: "https://a.example",
      contentHash: "hash-unsigned",
      sizeBytes: 20,
    },);

    expect(res.status,).toBe(401,);
  });

  test("reserve with a wrong PSK proof is rejected", async () => {
    const db = await dbFor();
    await upsertPeer(db, { origin: "https://a.example", state: "trusted", },);
    const res = await postReserve(PSK_CONFIG, {
      senderOrigin: "https://a.example",
      contentHash: "hash-badproof",
      sizeBytes: 20,
      proof: "0".repeat(64,),
    },);

    expect(res.status,).toBe(401,);
  });

  test("reserve with a valid PSK proof grants capacity", async () => {
    const reservationId = await reserveFor("https://a.example", 20,);
    expect(typeof reservationId,).toBe("string",);
  });

  test("valid envelope stores and verifies (A→B integrity)", async () => {
    // Deliver is now gated on a trusted peer that holds a reservation
    // (BUG-federation-authorization-who-may-publish-an-actor-undefined).
    const envelope = await sealContent({
      id: "route-content-1",
      origin: "https://a.example",
      content: "cross-server payload",
      cipher: routeCipher,
    },);

    const reservationId = await reserveFor("https://a.example", envelope.size, envelope.hash,);

    const res = await postDeliver(PSK_CONFIG, { envelope, reservationId, },);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { verdict: string };
    expect(body.verdict,).toBe("stored",);
    const replay = await postDeliver(PSK_CONFIG, { envelope, reservationId, },);
    const replayBody = (await replay.json()) as { verdict: string };
    expect(replayBody.verdict,).toBe("stale",);
  });

  test("deliver without a reservation is rejected (400)", async () => {
    const envelope = await sealContent({
      id: "route-content-nores",
      origin: "https://a.example",
      content: "unreserved payload",
      cipher: routeCipher,
    },);

    const res = await postDeliver(PSK_CONFIG, { envelope, },);
    expect(res.status,).toBe(400,);
  });

  test("deliver from an untrusted origin is rejected (403)", async () => {
    const reservationId = await reserveFor("https://stranger-deliver.example", 12,);
    const envelope = await sealContent({
      id: "route-content-untrusted",
      origin: "https://evil.example",
      content: "payload from nowhere",
      cipher: routeCipher,
    },);

    const res = await postDeliver(PSK_CONFIG, { envelope, reservationId, },);
    expect(res.status,).toBe(403,);
    const db = await dbFor();
    const row = await db
      .selectFrom("mesh_deliveries",)
      .select("content_id",)
      .where("content_id", "=", "route-content-untrusted",)
      .executeTakeFirst();

    expect(row,).toBeUndefined();
  });

  test("wrong-PSK envelope returns 400 and records nothing", async () => {
    const reservationId = await reserveFor("https://a.example", 16,);
    const envelope = await sealContent({
      id: "route-content-2",
      origin: "https://a.example",
      content: "tampered payload",
      cipher: pskCipher("other-psk",),
    },);

    const res = await postDeliver(PSK_CONFIG, { envelope, reservationId, },);
    expect(res.status,).toBe(400,);
    const db = await dbFor();
    const row = await db
      .selectFrom("mesh_deliveries",)
      .select("content_id",)
      .where("content_id", "=", "route-content-2",)
      .executeTakeFirst();

    expect(row,).toBeUndefined();
  });

  /** @param body Signed reserve body for `PSK_CONFIG` (route-test-psk). */
  async function postSignedReserve(body: {
    senderOrigin: string;
    contentHash: string;
    sizeBytes: number;
  },): Promise<Response> {
    return postReserve(PSK_CONFIG, {
      ...body,
      proof: await meshReserveProof("route-test-psk", body,),
    },);
  }

  test("reserve → deliver confirms the reservation", async () => {
    const db = await dbFor();
    await upsertPeer(db, { origin: "https://route-peer.example", state: "trusted", },);
    const envelope = await sealContent({
      id: "route-content-3",
      origin: "https://route-peer.example",
      content: "reserved payload!!",
      cipher: routeCipher,
    },);

    const reserve = await postSignedReserve({
      senderOrigin: "https://route-peer.example",
      contentHash: envelope.hash,
      sizeBytes: envelope.size,
    },);

    expect(reserve.status,).toBe(200,);
    const { reservationId, } = (await reserve.json()) as { reservationId: string };
    expect(typeof reservationId,).toBe("string",);

    const deliver = await postDeliver(PSK_CONFIG, { envelope, reservationId, },);
    expect(deliver.status,).toBe(200,);
    expect(((await deliver.json()) as { verdict: string }).verdict,).toBe("stored",);
    const row = await db
      .selectFrom("mesh_reservations",)
      .select(["state",],)
      .where("id", "=", reservationId,)
      .executeTakeFirstOrThrow();

    expect(row.state,).toBe("confirmed",);
  });

  test("reserve rejects untrusted peers (403) and exhausted capacity (409)", async () => {
    const db = await dbFor();
    await upsertPeer(db, {
      origin: "https://small-peer.example",
      state: "trusted",
      capacityBytes: 5,
    },);

    // An unsigned reserve answers 401 before trust is even consulted —
    // trust state must not leak to unauthenticated callers.
    const stranger = await postReserve(PSK_CONFIG, {
      senderOrigin: "https://stranger.example",
      contentHash: "x",
      sizeBytes: 1,
    },);

    expect(stranger.status,).toBe(401,);
    const first = await postSignedReserve({
      senderOrigin: "https://small-peer.example",
      contentHash: "y",
      sizeBytes: 3,
    },);

    expect(first.status,).toBe(200,);
    const second = await postSignedReserve({
      senderOrigin: "https://small-peer.example",
      contentHash: "z",
      sizeBytes: 3,
    },);

    expect(second.status,).toBe(409,);
    const malformed = await postReserve(PSK_CONFIG, { senderOrigin: "x", },);
    expect(malformed.status,).toBe(400,);
  });

  test("reserve rejects invalid origin and non-positive size with 400", async () => {
    const db = await dbFor();
    const invalidOrigin = await postSignedReserve({
      senderOrigin: "not a url",
      contentHash: "bad-origin-hash",
      sizeBytes: 4,
    },);

    expect(invalidOrigin.status,).toBe(400,);
    expect((await invalidOrigin.json() as { error: string }).error,).toContain("invalid sender origin",);

    await upsertPeer(db, { origin: "https://size-check-peer.example", state: "trusted", },);
    const invalidSize = await postSignedReserve({
      senderOrigin: "https://size-check-peer.example",
      contentHash: "bad-size-hash",
      sizeBytes: 0,
    },);

    expect(invalidSize.status,).toBe(400,);
    expect((await invalidSize.json() as { error: string }).error,).toContain("invalid size",);
  });

  test("forced DB failure on reserve answers 500 with a static message and no driver text", async () => {
    const db = await dbFor();
    const throwingDb = new Proxy(db, {
      get(target, prop,) {
        if (prop === "selectFrom") {
          return () => {
            throw new Error("SQLITE_BUSY: no such table: mesh_peers",);
          };
        }

        const value = Reflect.get(target, prop,);
        return typeof value === "function" ? value.bind(target,) : value;
      },
    },) as unknown as Db;

    const app = await federationRoutes({ config: PSK_CONFIG, database: throwingDb, },);
    const body = {
      senderOrigin: "https://failure-peer.example",
      contentHash: "failure-hash",
      sizeBytes: 4,
    };

    const res = await app.handle(
      new Request("http://localhost/api/mesh-reserve", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({
          ...body,
          proof: await meshReserveProof(ROUTE_PSK, body,),
        },),
      },),
    );

    expect(res.status,).toBe(500,);
    const parsed = await res.json() as { error: string };
    expect(parsed.error,).toBe("Internal server error",);
    expect(JSON.stringify(parsed,),).not.toContain("SQLITE_BUSY",);
  });

  test("reserve omits contentKey on a plaintext wire even with an SMK", async () => {
    await initSmk({
      serverEncryptionKey: "d".repeat(64,),
      required: false,
      compressThreshold: 128,
      compressAlgorithm: "gzip",
    },);

    const db = await dbFor();
    await upsertPeer(db, { origin: "https://plain-peer.example", state: "trusted", },);
    const res = await postSignedReserve({
      senderOrigin: "https://plain-peer.example",
      contentHash: "plain-hash",
      sizeBytes: 4,
    },);

    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { reservationId: string; contentKey?: unknown };
    expect(typeof body.reservationId,).toBe("string",);
    expect(body.contentKey,).toBeUndefined();
  });

  test("reserve issues contentKey behind a TLS-terminating proxy", async () => {
    await initSmk({
      serverEncryptionKey: "d".repeat(64,),
      required: false,
      compressThreshold: 128,
      compressAlgorithm: "gzip",
    },);

    const db = await dbFor();
    await upsertPeer(db, { origin: "https://proxy-peer.example", state: "trusted", },);
    const proxied: Config = {
      ...PSK_CONFIG,
      server: { ...PSK_CONFIG.server, trustProxy: true, },
    };

    const proxiedBody = {
      senderOrigin: "https://proxy-peer.example",
      contentHash: "proxy-hash",
      sizeBytes: 4,
    };

    const res = await postReserve(proxied, {
      ...proxiedBody,
      proof: await meshReserveProof("route-test-psk", proxiedBody,),
    },);

    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { reservationId: string; contentKey?: unknown };
    expect(typeof body.reservationId,).toBe("string",);
    expect(typeof body.contentKey,).toBe("string",);
  });
});
