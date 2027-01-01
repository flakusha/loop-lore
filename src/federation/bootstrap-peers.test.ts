// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import type { Config, FederationConfig, } from "../config/schema";
import type { Db, } from "../db";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import { bootstrapPeersFromConfig, } from "./bootstrap-peers";
import { upsertPeer, } from "./coordinator";
import { verifyPeerWorkloadToken, } from "./peer-workload-token";
import { assertTrustedPeer, } from "./sharing";

const PEER_A = "https://a.example";
const PEER_B = "https://b.example";

let fixture: TestDb | null = null;

/**
 * Each test owns a migrated in-memory database.
 * @returns Per-test database handle
 */
async function testDb(): Promise<Db> {
  fixture = await createTestDb();
  return fixture.db as Db;
}

afterEach(async () => {
  delete process.env.BOOTSTRAP_PEER_TOKEN_TEST;
  if (fixture !== null) {
    await destroyTestDb(fixture,);
    fixture = null;
  }
},);

/**
 * @param origins Configured peer origins
 * @param enabled Federation switch
 * @returns Config shape the bootstrap reads
 */
function config(origins: readonly string[], enabled = true,): Config {
  const federation: FederationConfig = {
    enabled,
    seeds: [],
    peers: origins.map((origin,) => ({ origin, })),
    meshPsk: "bootstrap-test-psk",
    duplication: { mode: "trusted", peers: [], },
  };

  return { federation, } as unknown as Config;
}

describe("bootstrapPeersFromConfig", () => {
  test("config peers become trusted rows; unlisted origins stay denied", async () => {
    const database = await testDb();
    const written = await bootstrapPeersFromConfig({ database, config: config([PEER_A, PEER_B,],), },);

    expect(written,).toEqual([PEER_A, PEER_B,],);
    expect(await assertTrustedPeer(database, PEER_A,),).not.toBeNull();
    expect(await assertTrustedPeer(database, PEER_B,),).not.toBeNull();
    expect(await assertTrustedPeer(database, "https://c.example",),).toBeNull();
  });

  test("disabled federation writes nothing", async () => {
    const database = await testDb();
    const written = await bootstrapPeersFromConfig({ database, config: config([PEER_A,], false,), },);

    expect(written,).toEqual([],);
    expect(await assertTrustedPeer(database, PEER_A,),).toBeNull();
  });

  test("invalid origins are skipped without throwing", async () => {
    const database = await testDb();
    const written = await bootstrapPeersFromConfig({
      database,
      config: config(["not-a-url", PEER_A,],),
    },);

    expect(written,).toEqual([PEER_A,],);
    expect(await assertTrustedPeer(database, PEER_A,),).not.toBeNull();
  });

  test("two boots are idempotent and trusted rows keep their capabilities", async () => {
    const database = await testDb();
    await upsertPeer(database, {
      origin: PEER_A,
      state: "trusted",
      capabilities: ["chat",],
    },);

    await bootstrapPeersFromConfig({ database, config: config([PEER_A,],), },);
    await bootstrapPeersFromConfig({ database, config: config([PEER_A,],), },);

    const rows = await database.selectFrom("mesh_peers",).selectAll().execute();
    expect(rows.length,).toBe(1,);
    expect(rows[0]?.state,).toBe("trusted",);
    expect(rows[0]?.capabilities,).toBe('["chat"]',);
    expect(rows[0]?.shared_token_enc,).toBeNull();
  });

  test("a non-trusted row is upgraded, never downgraded", async () => {
    const database = await testDb();
    await upsertPeer(database, { origin: PEER_A, state: "pending", },);
    const written = await bootstrapPeersFromConfig({ database, config: config([PEER_A,],), },);

    expect(written,).toEqual([PEER_A,],);
    expect(await assertTrustedPeer(database, PEER_A,),).not.toBeNull();
  });
});

const LOOPBACK_PEER = "http://127.0.0.1:4010";
const TOKEN_ENV = "BOOTSTRAP_PEER_TOKEN_TEST";
const TOKEN_KEY = "bootstrap-test-encryption-key-0123456789";
const TOKEN_VALUE = "bootstrap-secret-token-value";

/**
 * @param origin Configured peer origin
 * @param encryptionKey BYOK key for the cast config; "" omits it
 * @returns Config shape naming sharedTokenEnv for the peer
 */
function configWithTokenEnv(origin: string, encryptionKey: string,): Config {
  const federation: FederationConfig = {
    enabled: true,
    seeds: [],
    peers: [{ origin, sharedTokenEnv: TOKEN_ENV, },],
    meshPsk: "bootstrap-test-psk",
    duplication: { mode: "trusted", peers: [], },
  };

  return { federation, byoKey: { encryptionKey, }, } as unknown as Config;
}

describe("bootstrapPeersFromConfig sharedTokenEnv", () => {
  test("env token is stored encrypted and verifies; loopback auth mode is host-local", async () => {
    const database = await testDb();
    process.env[TOKEN_ENV] = TOKEN_VALUE;
    const written = await bootstrapPeersFromConfig({
      database,
      config: configWithTokenEnv(LOOPBACK_PEER, TOKEN_KEY,),
    },);

    expect(written,).toEqual([LOOPBACK_PEER,],);
    const rows = await database.selectFrom("mesh_peers",).selectAll().execute();
    expect(rows[0]?.state,).toBe("trusted",);
    expect(rows[0]?.shared_token_enc,).not.toBeNull();
    expect(rows[0]?.shared_token_enc,).not.toContain(TOKEN_VALUE,);
    expect(rows[0]?.auth_mode,).toBe("host-local",);
    expect(
      await verifyPeerWorkloadToken(database, {
        origin: LOOPBACK_PEER,
        presented: TOKEN_VALUE,
        encryptionKey: TOKEN_KEY,
      },),
    ).toBe(true,);
  });

  test("unset env var degrades to a tokenless trusted row", async () => {
    const database = await testDb();
    delete process.env[TOKEN_ENV];
    await bootstrapPeersFromConfig({
      database,
      config: configWithTokenEnv(LOOPBACK_PEER, TOKEN_KEY,),
    },);

    const rows = await database.selectFrom("mesh_peers",).selectAll().execute();
    expect(rows[0]?.state,).toBe("trusted",);
    expect(rows[0]?.shared_token_enc,).toBeNull();
  });

  test("no encryption key degrades to a tokenless trusted row", async () => {
    const database = await testDb();
    process.env[TOKEN_ENV] = TOKEN_VALUE;
    await bootstrapPeersFromConfig({
      database,
      config: configWithTokenEnv(LOOPBACK_PEER, "",),
    },);

    const rows = await database.selectFrom("mesh_peers",).selectAll().execute();
    expect(rows[0]?.state,).toBe("trusted",);
    expect(rows[0]?.shared_token_enc,).toBeNull();
  });

  test("a later boot never overwrites a stored bootstrap token", async () => {
    const database = await testDb();
    process.env[TOKEN_ENV] = TOKEN_VALUE;
    await bootstrapPeersFromConfig({
      database,
      config: configWithTokenEnv(LOOPBACK_PEER, TOKEN_KEY,),
    },);

    const [first,] = await database.selectFrom("mesh_peers",).select("shared_token_enc",).execute();

    process.env[TOKEN_ENV] = "rotated-token-value";
    const written = await bootstrapPeersFromConfig({
      database,
      config: configWithTokenEnv(LOOPBACK_PEER, TOKEN_KEY,),
    },);

    const [second,] = await database.selectFrom("mesh_peers",).select("shared_token_enc",).execute();

    expect(written,).toEqual([],);
    expect(second?.shared_token_enc,).toBe(first?.shared_token_enc,);
  });
});
