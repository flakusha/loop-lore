// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import type { Config, FederationConfig, } from "../config/schema";
import type { Db, } from "../db";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import { federationRoutes, } from "./federation";

let fixture: TestDb | null = null;

afterEach(async () => {
  if (fixture !== null) {
    await destroyTestDb(fixture,);
    fixture = null;
  }
},);

/**
 * @param nodeRole Federation node role
 * @returns Config for one in-process instance
 */
function config(nodeRole: "instance" | "relay",): Config {
  const federation: FederationConfig = {
    enabled: true,
    nodeRole,
    seeds: [],
    peers: [],
    meshPsk: "node-role-test-psk",
    duplication: { mode: "trusted", peers: [], },
    workloadOffload: { classes: ["chat",], },
  } as unknown as FederationConfig;

  return {
    server: { host: "127.0.0.1", port: 0, tls: undefined, },
    auth: { registrationOpen: false, },
    federation,
  } as unknown as Config;
}

describe("federation.nodeRole", () => {
  test("relay advertises its role, keeps discovery, declares no workload class", async () => {
    fixture = await createTestDb();
    const app = federationRoutes({ config: config("relay",), database: fixture.db as Db, },);

    const state = await app.handle(new Request("http://localhost/api/instance-state",),);
    expect(state.status,).toBe(200,);
    expect(await state.json(),).toMatchObject({ nodeRole: "relay", capabilities: [], },);
    const discovery = await app.handle(new Request("http://localhost/.well-known/nodeinfo",),);
    expect(discovery.status,).toBe(200,);
  });

  test("relay mounts no local workload executor", async () => {
    fixture = await createTestDb();
    const app = federationRoutes({ config: config("relay",), database: fixture.db as Db, },);

    const work = await app.handle(
      new Request("http://localhost/api/peer-work/run", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: "{}",
      },),
    );

    expect(work.status,).toBe(404,);
  });

  test("default instance role still advertises its declared classes", async () => {
    fixture = await createTestDb();
    const app = federationRoutes({ config: config("instance",), database: fixture.db as Db, },);

    const state = await app.handle(new Request("http://localhost/api/instance-state",),);
    expect(await state.json(),).toMatchObject({ nodeRole: "instance", capabilities: ["chat",], },);
  });
});
