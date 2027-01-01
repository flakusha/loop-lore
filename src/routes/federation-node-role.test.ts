// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import { instanceIdFor, } from "../config/advertised-bind";
import type { Config, FederationConfig, } from "../config/schema";
import type { Db, } from "../db";
import { setPeerState, } from "../federation/coordinator";
import { savePeerWorkload, } from "../federation/peer-registry";
import { PeerWorkErrorCode, readPeerWorkErrorCode, } from "../federation/peer-work-wire";
import {
  enrolInstanceProject,
  ingestGossipInstanceProjects,
  listInstanceProjects,
} from "../projects/project-service";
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

describe("federation instance-state enrolment gossip section", () => {
  test(
    "advertises own enrolments and total; empty complete section; omitted when self-announce opted out",
    async () => {
      fixture = await createTestDb();
      const db = fixture.db;
      const app = federationRoutes({ config: config("instance",), database: db as Db, },);
      const readState = async (): Promise<{ instanceProjects?: unknown[]; instanceProjectsTotal?: number }> =>
        (await (await app.handle(new Request("http://localhost/api/instance-state",),)).json()) as {
          instanceProjects?: unknown[];
          instanceProjectsTotal?: number;
        };

      expect(await readState(),).toMatchObject({ instanceProjects: [], instanceProjectsTotal: 0, },);

      await db
        .insertInto("projects",)
        .values({
          id: "prj-a",
          root: "/srv/prj-a",
          common_dir: "/srv/prj-a.git",
          display_name: "prj-a",
          remote_hint: null,
          probed_at: null,
        },)
        .execute();

      const selfId = instanceIdFor({ host: "127.0.0.1", port: 0, },);
      await enrolInstanceProject(db, { instanceId: selfId, projectId: "prj-a", caps: ["rag",], },);

      const advertised = await readState();
      expect(advertised.instanceProjectsTotal,).toBe(1,);
      expect(advertised.instanceProjects,).toEqual([
        { instanceId: selfId, projectId: "prj-a", caps: ["rag",], lastHeartbeatAt: expect.any(String,), },
      ],);

      const previous = process.env.LOOP_LORE_NO_SELF_ANNOUNCE;
      process.env.LOOP_LORE_NO_SELF_ANNOUNCE = "1";
      try {
        expect(await readState(),).not.toHaveProperty("instanceProjects",);
        expect(await readState(),).not.toHaveProperty("instanceProjectsTotal",);
      } finally {
        if (previous === undefined) { delete process.env.LOOP_LORE_NO_SELF_ANNOUNCE; }
        else { process.env.LOOP_LORE_NO_SELF_ANNOUNCE = previous; }
      }
    },
    { timeout: 30_000, },
  );

  test("instanceProjectsTotal is the uncapped own count when the list truncates", async () => {
    fixture = await createTestDb();
    const db = fixture.db;
    const app = federationRoutes({ config: config("instance",), database: db as Db, },);
    const selfId = instanceIdFor({ host: "127.0.0.1", port: 0, },);
    const total = 65;
    for (let i = 0; i < total; i++) {
      const projectId = `prj-${String(i,).padStart(2, "0",)}`;
      await db
        .insertInto("projects",)
        .values({
          id: projectId,
          root: `/srv/${projectId}`,
          common_dir: `/srv/${projectId}.git`,
          display_name: projectId,
          remote_hint: null,
          probed_at: null,
        },)
        .execute();

      await enrolInstanceProject(db, { instanceId: selfId, projectId, caps: ["rag",], },);
    }

    const advertised = (await (await app.handle(new Request("http://localhost/api/instance-state",),)).json()) as {
      instanceProjects?: unknown[];
      instanceProjectsTotal?: number;
    };

    expect(advertised.instanceProjects,).toHaveLength(64,);
    expect(advertised.instanceProjectsTotal,).toBe(total,);
  }, { timeout: 30_000, },);

  test("complete gossip advertisement deletes absent NULL row, credential-bound survives", async () => {
    fixture = await createTestDb();
    const db = fixture.db;
    const sender = "peer-inst:9";

    for (const projectId of ["prj-a", "prj-b", "prj-c",]) {
      await db
        .insertInto("projects",)
        .values({
          id: projectId,
          root: `/srv/${projectId}`,
          common_dir: `/srv/${projectId}.git`,
          display_name: projectId,
          remote_hint: null,
          probed_at: null,
        },)
        .execute();
    }

    await ingestGossipInstanceProjects(db, sender, [
      { instanceId: sender, projectId: "prj-a", caps: [], },
      { instanceId: sender, projectId: "prj-b", caps: [], },
    ], { instanceProjectsTotal: 2, },);

    await enrolInstanceProject(db, {
      instanceId: sender,
      projectId: "prj-b",
      caps: [],
      caller: { credentialId: "cred-x", },
    },);

    await enrolInstanceProject(db, { instanceId: sender, projectId: "prj-c", caps: [], },);

    const result = await ingestGossipInstanceProjects(db, sender, [
      { instanceId: sender, projectId: "prj-a", caps: [], },
    ], { instanceProjectsTotal: 1, },);

    expect(result.deleted,).toBe(1,);
    expect(await listInstanceProjects(db, "prj-c",),).toEqual([],);

    const bound = await db
      .selectFrom("instance_projects",)
      .select("credential_id",)
      .where("instance_id", "=", sender,)
      .where("project_id", "=", "prj-b",)
      .executeTakeFirst();

    expect(bound?.credential_id,).toBe("cred-x",);
  });
});
