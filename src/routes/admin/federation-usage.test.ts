// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The usage/quota dashboard read, exercised directly rather than through the
 * composed admin surface: `GET /api/admin/federation/usage`.
 *
 * The load-bearing contract is the instance identity block, which the panel
 * shows even when federation is off: it mirrors `/api/instance-state` and must
 * never turn a partial config into a 500.
 */
import { beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { resetHealthCache, } from "../../admin/provider-health";
import { resetAdvertisedBindForTests, } from "../../config/advertised-bind";
import { APP_NAME, APP_VERSION, } from "../../config/constants";
import type { Config, } from "../../config/schema";
import { PeerWorkloadClass, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { upsertPeer, } from "../../federation/coordinator";
import { resetGossipService, } from "../../federation/gossip";
import { createTestDb, } from "../../test-utils/create-test-db";
import { federationUsageRoutes, } from "./federation-usage";

const SECRET = "admin-fed-encryption-key-0123456789";
const REMOTE = "https://gpu.example";
const PUBLIC_ORIGIN = "https://lore.example";

/** The subset of the usage payload this suite reads. */
interface UsageBody {
  enabled: boolean;
  instance: {
    instanceId: string;
    origin: string;
    nodeRole: string;
    software: { name: string; version: string };
    state: string;
  } | null;
  peers: { origin: string; hasSharedToken: boolean }[];
  storage: { totalBytes: number } | null;
  gossipIngest: { stored: number; dropped: number } | null;
}

/**
 * A config carrying a real `server` block (so identity is non-blank) unless
 * `withServer` is explicitly false.
 * @param options
 * @returns {Config}
 */
function testConfig(
  options: { federationEnabled?: boolean; nodeRole?: "instance" | "relay"; withServer?: boolean } = {},
): Config {
  return {
    ...(options.withServer === false
      ? {}
      : { server: { host: "localhost", port: 3000, publicOrigin: PUBLIC_ORIGIN, }, }),
    federation: {
      enabled: options.federationEnabled ?? true,
      ...(options.nodeRole === undefined ? {} : { nodeRole: options.nodeRole, }),
      peers: [],
      seeds: [],
    },
    byoKey: { encryptionKey: SECRET, },
  } as unknown as Config;
}

/**
 * Mount only the usage router under the admin prefix, with the same auth
 * context the admin tree derives.
 * @param db
 * @param config
 * @param federationEnabled
 * @returns {Elysia}
 */
function createApp(db: Kysely<DB>, config: Config, federationEnabled = true,): Elysia {
  return new Elysia({ name: "test-fed-usage", },)
    .derive(() => ({ userId: "test-user-admin", userRole: "admin", sessionId: "s1", }))
    .use(
      federationUsageRoutes({ database: db, config, federationEnabled, encryptionKey: SECRET, }, "/api",),
    ) as unknown as Elysia;
}

/**
 * @param app
 * @returns {Promise<{ status: number; body: UsageBody }>}
 */
async function readUsage(app: Elysia,): Promise<{ status: number; body: UsageBody }> {
  const res = await app.handle(new Request("http://localhost/api/admin/federation/usage",),);

  return { status: res.status, body: await res.json() as UsageBody, };
}

// The identity derivation reads two process-global caches; reset them so a
// leaked listener port or provider verdict from a sibling case cannot move
// the asserted identity.
beforeEach(() => {
  resetAdvertisedBindForTests();
  resetHealthCache();
  // The gossip singleton is process-global: a sibling suite may have left
  // one behind, which would move the additive gossipIngest assertion.
  resetGossipService();
},);

describe("federation usage route", () => {
  test("the enabled read returns this instance's identity and the usage fields", async () => {
    const { db, } = await createTestDb();
    await upsertPeer(db, { origin: REMOTE, state: "trusted", capabilities: [PeerWorkloadClass.Chat,], },);
    const { status, body, } = await readUsage(createApp(db, testConfig(),),);

    expect(status,).toBe(200,);
    expect(body.enabled,).toBe(true,);
    expect(body.instance,).toEqual({
      instanceId: "localhost:3000",
      origin: PUBLIC_ORIGIN,
      nodeRole: "instance",
      software: { name: APP_NAME, version: APP_VERSION, },
      state: "ok",
    },);

    // The existing usage fields are still projected alongside the identity.
    expect(body.peers,).toHaveLength(1,);
    expect(body.peers[0]?.origin,).toBe(REMOTE,);
    expect(body.peers[0]?.hasSharedToken,).toBe(false,);
    expect(body.storage?.totalBytes,).toBe(0,);
    // No gossip poll has run in this process: the additive field stays null.
    expect(body.gossipIngest,).toBeNull();
    await db.destroy();
  });

  test("federation off still returns the instance and the explicit off state", async () => {
    const { db, } = await createTestDb();
    const { status, body, } = await readUsage(
      createApp(db, testConfig({ federationEnabled: false, nodeRole: "relay", },), false,),
    );

    expect(status,).toBe(200,);
    expect(body.enabled,).toBe(false,);
    expect(body.peers,).toEqual([],);
    expect(body.storage,).toBeNull();
    expect(body.instance?.instanceId,).toBe("localhost:3000",);
    expect(body.instance?.origin,).toBe(PUBLIC_ORIGIN,);
    expect(body.instance?.nodeRole,).toBe("relay",);
    expect(body.instance?.software,).toEqual({ name: APP_NAME, version: APP_VERSION, },);
    await db.destroy();
  });

  test("a partial config yields a blank identity instead of a 500", async () => {
    const { db, } = await createTestDb();
    const { status, body, } = await readUsage(createApp(db, testConfig({ withServer: false, },),),);

    expect(status,).toBe(200,);
    expect(body.instance?.instanceId,).toBe("",);
    expect(body.instance?.origin,).toBe("",);
    // The rest of the identity is still reported: only the server-derived
    // fields depend on a complete config.
    expect(body.instance?.nodeRole,).toBe("instance",);
    expect(body.instance?.software,).toEqual({ name: APP_NAME, version: APP_VERSION, },);
    await db.destroy();
  });
});
