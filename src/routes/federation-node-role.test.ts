// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import type { Config, FederationConfig, } from "../config/schema";
import type { Db, } from "../db";
import { setPeerState, } from "../federation/coordinator";
import { savePeerWorkload, } from "../federation/peer-registry";
import { PeerWorkErrorCode, readPeerWorkErrorCode, } from "../federation/peer-work-wire";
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
    byoKey: { encryptionKey: "node-role-key", },
  } as unknown as Config;
}

// The two tests that call `/api/instance-state` pay the build-identity hash:
// the first such request in a process runs `computeBuildIdentity()`, which
// walks and hashes the whole source tree (~900ms measured in isolation).
// Under full-suite load that walk stretches past bun's 5000ms default
// per-test timeout, so those two tests carry an explicit 30s budget
// (~30x the isolated cost) instead of failing spuriously.
describe("federation.nodeRole", () => {
  test("relay advertises its role and forwardable classes, keeps discovery", async () => {
    fixture = await createTestDb();
    const app = federationRoutes({ config: config("relay",), database: fixture.db as Db, },);

    const state = await app.handle(new Request("http://localhost/api/instance-state",),);
    expect(state.status,).toBe(200,);
    expect(await state.json(),).toMatchObject({ nodeRole: "relay", capabilities: ["relay", "chat",], },);
    const discovery = await app.handle(new Request("http://localhost/.well-known/nodeinfo",),);
    expect(discovery.status,).toBe(200,);
  }, { timeout: 30_000, },);

  test("relay never executes locally: it fails closed without a next hop", async () => {
    fixture = await createTestDb();
    await savePeerWorkload(fixture.db, {
      origin: "https://caller.example",
      encryptionKey: "node-role-key",
      authMode: "tls",
      workloadTrust: true,
      allowedWorkloadClasses: ["chat",],
      sharedToken: "caller-token",
    },);

    await setPeerState(fixture.db, "https://caller.example", "trusted",);
    const app = federationRoutes({ config: config("relay",), database: fixture.db as Db, },);

    const work = await app.handle(
      new Request("http://localhost/api/peer-work/run", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-peer-origin": "https://caller.example",
          authorization: "Bearer caller-token",
          "x-peer-hop-ttl": "3",
        },
        body: JSON.stringify({
          workloadClass: "chat",
          assignmentKey: "assign-1",
          provider: "local",
          model: "test",
          messages: [],
        },),
      },),
    );

    expect(work.status,).toBe(403,);
    expect(readPeerWorkErrorCode(await work.json(),),).toBe(PeerWorkErrorCode.RelayNoNextHop,);
  });

  test("relay refuses mesh content envelopes: registry-only forwarder", async () => {
    fixture = await createTestDb();
    const body = JSON.stringify({
      senderOrigin: "https://peer.example",
      contentHash: "hash-1",
      sizeBytes: 12,
    },);

    const request = () =>
      new Request("http://localhost/api/mesh-reserve", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body,
      },);

    const relay = federationRoutes({ config: config("relay",), database: fixture.db as Db, },);
    const refused = await relay.handle(request(),);
    expect(refused.status,).toBe(403,);
    expect(await refused.json(),).toMatchObject({ code: "FORBIDDEN", },);
    expect(
      await fixture.db.selectFrom("mesh_reservations",).selectAll().execute(),
    ).toHaveLength(0,);

    const instance = federationRoutes({ config: config("instance",), database: fixture.db as Db, },);
    expect((await instance.handle(request(),)).status,).not.toBe(403,);
  });

  test("relay refuses mesh content envelopes: retract is registry-only", async () => {
    fixture = await createTestDb();
    const body = JSON.stringify({ contentId: "content-1", origin: "https://peer.example", },);

    const request = () =>
      new Request("http://localhost/api/mesh-retract", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body,
      },);

    const relay = federationRoutes({ config: config("relay",), database: fixture.db as Db, },);
    const refused = await relay.handle(request(),);
    expect(refused.status,).toBe(403,);
    expect(await refused.json(),).toMatchObject({ code: "FORBIDDEN", },);

    const instance = federationRoutes({ config: config("instance",), database: fixture.db as Db, },);
    expect((await instance.handle(request(),)).status,).not.toBe(403,);
  });

  test("default instance role still advertises its declared classes", async () => {
    fixture = await createTestDb();
    const app = federationRoutes({ config: config("instance",), database: fixture.db as Db, },);

    const state = await app.handle(new Request("http://localhost/api/instance-state",),);
    expect(await state.json(),).toMatchObject({ nodeRole: "instance", capabilities: ["chat",], },);
  }, { timeout: 30_000, },);
});
