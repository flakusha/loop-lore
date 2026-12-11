// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import type { Config, FederationConfig, } from "../config/schema";
import type { Db, } from "../db";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import { bootstrapPeersFromConfig, } from "./bootstrap-peers";
import { upsertPeer, } from "./coordinator";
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
