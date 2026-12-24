// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * self-announce.test.ts — boot self-announce + heartbeat (D-5 follow-up).
 *
 * Resource contract (parallel-safe): per-test in-memory DB via
 * createTestDb, fake timers for the heartbeat timer test (no real waits),
 * advertised-bind reset in afterEach. No ports, no env mutation.
 */
import { afterEach, beforeEach, describe, expect, test, vi, } from "bun:test";
import type { Kysely, } from "kysely";
import {
  instanceIdFor,
  resetAdvertisedBindForTests,
  setAdvertisedBind,
} from "../config/advertised-bind";
import type { DB, } from "../db/schema";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import {
  enrolInstanceProject,
  GOSSIP_INSTANCE_PROJECTS_MAX_ENTRIES,
  ingestGossipInstanceProjects,
  INSTANCE_PROJECT_STALE_MS,
  instanceIdError,
  listInstanceProjects,
  listOwnInstanceProjectsForGossip,
  revokeInstanceProject,
} from "./project-service";
import {
  announceInstanceProjects,
  INSTANCE_PROJECT_HEARTBEAT_MS,
  selfAnnounceEnabled,
  startInstanceProjectHeartbeat,
  startSelfAnnounce,
  touchAnnouncedInstanceProjects,
} from "./self-announce";

let fixture: TestDb;
let db: Kysely<DB>;

beforeEach(async () => {
  fixture = await createTestDb();
  db = fixture.db;
},);

afterEach(async () => {
  resetAdvertisedBindForTests();
  await destroyTestDb(fixture,);
},);

/** Seed one registry project row (FK parent for enrolments). */
async function seedProject(id: string,): Promise<void> {
  await db
    .insertInto("projects",)
    .values({
      id,
      root: `/srv/${id}`,
      common_dir: `/srv/${id}.git`,
      display_name: id,
      remote_hint: null,
      probed_at: null,
    },)
    .execute();
}

/** Force one enrolment's heartbeat 600 s into the past (stale). */
async function backdate(instanceId: string, projectId: string,): Promise<string> {
  const backdated = new Date(Date.now() - 600_000,).toISOString();
  await db
    .updateTable("instance_projects",)
    .set({ last_heartbeat_at: backdated, },)
    .where("instance_id", "=", instanceId,)
    .where("project_id", "=", projectId,)
    .execute();

  return backdated;
}

/** Drain pending promise microtasks after a fake-timer tick. */
async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 48; i++) { await Promise.resolve(); }
}

describe("announceInstanceProjects", () => {
  test("enrols this instance on every registered project, credential NULL, fresh heartbeat", async () => {
    await seedProject("prj-a",);
    await seedProject("prj-b",);

    const enrolled = await announceInstanceProjects(db, { instanceId: "127.0.0.1:4010", caps: ["chat", "image",], },);

    expect(enrolled.map((row,) => row.projectId),).toEqual(["prj-a", "prj-b",],);
    for (const projectId of ["prj-a", "prj-b",]) {
      expect(enrolled.find((row,) => row.projectId === projectId)?.caps,).toEqual(["chat", "image",],);
      const listed = await listInstanceProjects(db, projectId,);
      expect(listed,).toHaveLength(1,);
      expect(listed[0]?.stale,).toBe(false,);
      const raw = await db
        .selectFrom("instance_projects",)
        .select("credential_id",)
        .where("instance_id", "=", "127.0.0.1:4010",)
        .where("project_id", "=", projectId,)
        .executeTakeFirst();

      expect(raw?.credential_id,).toBeNull();
    }

    // Re-announce is an upsert: restart refreshes caps, no duplicate rows.
    const again = await announceInstanceProjects(db, { instanceId: "127.0.0.1:4010", caps: ["rag",], },);
    expect(again,).toHaveLength(2,);
    expect((await listInstanceProjects(db, "prj-a",))[0]?.caps,).toEqual(["rag",],);
  });

  test("empty registry enrols nothing and does not throw", async () => {
    expect(await announceInstanceProjects(db, { instanceId: "127.0.0.1:4010", },),).toEqual([],);
    expect(await db.selectFrom("instance_projects",).selectAll().execute(),).toEqual([],);
  });

  test("invalid instanceId enrols nothing instead of throwing into boot", async () => {
    await seedProject("prj-a",);
    expect(await announceInstanceProjects(db, { instanceId: "", },),).toEqual([],);
    expect(await db.selectFrom("instance_projects",).selectAll().execute(),).toEqual([],);
  });
});

describe("heartbeat tick + timer", () => {
  test("one tick restores freshness for a backdated row", async () => {
    await seedProject("prj-a",);
    await announceInstanceProjects(db, { instanceId: "self:1", },);
    await backdate("self:1", "prj-a",);
    expect((await listInstanceProjects(db, "prj-a",))[0]?.stale,).toBe(true,);

    expect(await touchAnnouncedInstanceProjects(db, "self:1",),).toBe(1,);
    expect((await listInstanceProjects(db, "prj-a",))[0]?.stale,).toBe(false,);
  });

  test("tick never resurrects a revoked row", async () => {
    await seedProject("prj-a",);
    await announceInstanceProjects(db, { instanceId: "self:1", },);
    expect(await revokeInstanceProject(db, { instanceId: "self:1", projectId: "prj-a", },),).toBe(true,);

    expect(await touchAnnouncedInstanceProjects(db, "self:1",),).toBe(0,);
    expect(await listInstanceProjects(db, "prj-a",),).toEqual([],);
  });

  test("timer ticks on the injected interval and stop() halts further touches", async () => {
    await seedProject("prj-a",);
    await announceInstanceProjects(db, { instanceId: "self:1", },);
    const backdated = await backdate("self:1", "prj-a",);

    vi.useFakeTimers();
    const stop = startInstanceProjectHeartbeat(db, { instanceId: "self:1", intervalMs: 1_000, },);
    try {
      vi.advanceTimersByTime(1_000,);
      await flushMicrotasks();
      expect((await listInstanceProjects(db, "prj-a",))[0]?.stale,).toBe(false,);

      const again = await backdate("self:1", "prj-a",);
      stop();
      vi.advanceTimersByTime(5_000,);
      await flushMicrotasks();
      const row = await db
        .selectFrom("instance_projects",)
        .select("last_heartbeat_at",)
        .where("instance_id", "=", "self:1",)
        .executeTakeFirst();

      expect(row?.last_heartbeat_at,).toBe(again,);
      expect(row?.last_heartbeat_at,).not.toBe(backdated,);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  test("default heartbeat interval sits strictly under the stale window", () => {
    expect(INSTANCE_PROJECT_HEARTBEAT_MS,).toBeLessThan(INSTANCE_PROJECT_STALE_MS,);
    expect(INSTANCE_PROJECT_HEARTBEAT_MS * 2,).toBeLessThanOrEqual(INSTANCE_PROJECT_STALE_MS,);
  });
});

describe("startSelfAnnounce gating + revoke", () => {
  test("LOOP_LORE_NO_SELF_ANNOUNCE=1 opts out; anything else stays on", async () => {
    await seedProject("prj-a",);
    expect(selfAnnounceEnabled({},),).toBe(true,);
    expect(selfAnnounceEnabled({ LOOP_LORE_NO_SELF_ANNOUNCE: "1", },),).toBe(false,);
    expect(selfAnnounceEnabled({ LOOP_LORE_NO_SELF_ANNOUNCE: "0", },),).toBe(true,);

    const handle = await startSelfAnnounce(db, {
      instanceId: "self:1",
      env: { LOOP_LORE_NO_SELF_ANNOUNCE: "1", },
    },);

    expect(handle,).toBeUndefined();
    expect(await db.selectFrom("instance_projects",).selectAll().execute(),).toEqual([],);
  });

  test("handle.revoke() stops the timer and removes announced rows", async () => {
    await seedProject("prj-a",);
    const handle = await startSelfAnnounce(db, { instanceId: "self:1", caps: ["chat",], env: {}, },);
    expect(handle,).toBeDefined();
    expect(await listInstanceProjects(db, "prj-a",),).toHaveLength(1,);

    await handle!.revoke();
    expect(await listInstanceProjects(db, "prj-a",),).toEqual([],);
    // stop stays idempotent after revoke.
    handle!.stop();
  });
});

describe("instanceIdFor derivation", () => {
  test("configured port before bind, advertised port after; passes the validator", () => {
    expect(instanceIdFor({ host: "127.0.0.1", port: 3000, },),).toBe("127.0.0.1:3000",);
    expect(instanceIdError(instanceIdFor({ host: "127.0.0.1", port: 3000, },),),).toBeNull();

    setAdvertisedBind({ httpPort: 4010, },);
    expect(instanceIdFor({ host: "127.0.0.1", port: 3000, },),).toBe("127.0.0.1:4010",);
    expect(instanceIdError(instanceIdFor({ host: "127.0.0.1", port: 3000, },),),).toBeNull();
  });
});

describe("gossip instance_projects transport", () => {
  const sender = "peer-inst:9";

  test("sender collects only own rows, bounded by the gossip cap", async () => {
    await seedProject("prj-a",);
    await seedProject("prj-b",);
    await announceInstanceProjects(db, { instanceId: sender, caps: ["chat",], },);
    await announceInstanceProjects(db, { instanceId: "other:1", caps: ["rag",], },);

    const own = await listOwnInstanceProjectsForGossip(db, sender,);
    expect(own.map((row,) => row.projectId),).toEqual(["prj-a", "prj-b",],);
    expect(own[0]?.caps,).toEqual(["chat",],);
    expect(GOSSIP_INSTANCE_PROJECTS_MAX_ENTRIES,).toBe(64,);
    const nobody = await listOwnInstanceProjectsForGossip(db, "nobody:1",);
    expect(nobody,).toEqual([],);
  });

  test("valid gossip enrolment stored credential-NULL; receipt stamp drives staleness", async () => {
    await seedProject("prj-a",);
    const entry = { instanceId: sender, projectId: "prj-a", caps: ["rag",], };
    const backdated = Date.now() - 600_000;
    const stale = await ingestGossipInstanceProjects(db, sender, [entry,], { now: () => backdated, },);
    expect(stale,).toEqual({ stored: 1, dropped: 0, },);
    expect((await listInstanceProjects(db, "prj-a",))[0]?.stale,).toBe(true,);
    const raw = await db
      .selectFrom("instance_projects",)
      .select("credential_id",)
      .where("instance_id", "=", sender,)
      .where("project_id", "=", "prj-a",)
      .executeTakeFirst();

    expect(raw?.credential_id,).toBeNull();

    const fresh = await ingestGossipInstanceProjects(db, sender, [{ ...entry, caps: ["chat",], },],);
    expect(fresh,).toEqual({ stored: 1, dropped: 0, },);
    const listed = await listInstanceProjects(db, "prj-a",);
    expect(listed[0]?.stale,).toBe(false,);
    expect(listed[0]?.caps,).toEqual(["chat",],);
  });

  test("forged instanceId entries dropped and never stored; invalid sender drops the batch", async () => {
    await seedProject("prj-a",);
    const result = await ingestGossipInstanceProjects(db, sender, [
      { instanceId: "victim:1", projectId: "prj-a", caps: ["rag",], },
      { instanceId: sender, projectId: "prj-a", caps: ["chat",], },
    ],);

    expect(result,).toEqual({ stored: 1, dropped: 1, },);
    const listed = await listInstanceProjects(db, "prj-a",);
    expect(listed.map((row,) => row.instanceId),).toEqual([sender,],);

    const badSender = await ingestGossipInstanceProjects(db, null, [
      { instanceId: sender, projectId: "prj-a", caps: [], },
    ],);

    expect(badSender,).toEqual({ stored: 0, dropped: 1, },);
  });

  test("gossip refresh preserves credential binding on an existing row (raw-row assert)", async () => {
    await seedProject("prj-a",);
    await enrolInstanceProject(db, {
      instanceId: sender,
      projectId: "prj-a",
      caps: ["chat",],
      caller: { credentialId: "cred-a", },
    },);

    const result = await ingestGossipInstanceProjects(db, sender, [
      { instanceId: sender, projectId: "prj-a", caps: ["rag",], },
    ],);

    expect(result,).toEqual({ stored: 1, dropped: 0, },);
    const raw = await db
      .selectFrom("instance_projects",)
      .selectAll()
      .where("instance_id", "=", sender,)
      .where("project_id", "=", "prj-a",)
      .executeTakeFirst();

    expect(raw?.credential_id,).toBe("cred-a",);
    expect((await listInstanceProjects(db, "prj-a",))[0]?.caps,).toEqual(["rag",],);
  });

  test("unknown project skipped and invalid caps dropped individually, siblings stored", async () => {
    await seedProject("prj-a",);
    await seedProject("prj-b",);
    const result = await ingestGossipInstanceProjects(db, sender, [
      { instanceId: sender, projectId: "prj-unknown", caps: [], },
      { instanceId: sender, projectId: "prj-a", caps: Array.from({ length: 33, }, () => "cap",), },
      { instanceId: sender, projectId: "prj-b", caps: ["rag",], },
      "garbage",
    ],);

    expect(result,).toEqual({ stored: 1, dropped: 3, },);
    expect(await listInstanceProjects(db, "prj-a",),).toEqual([],);
    expect(await listInstanceProjects(db, "prj-b",),).toHaveLength(1,);
  });

  test("entries beyond the gossip cap are dropped", async () => {
    await seedProject("prj-a",);
    const filler = Array.from({ length: GOSSIP_INSTANCE_PROJECTS_MAX_ENTRIES, }, () => ({
      instanceId: sender,
      projectId: "prj-unknown",
      caps: [],
    }),);

    const result = await ingestGossipInstanceProjects(db, sender, [
      ...filler,
      { instanceId: sender, projectId: "prj-a", caps: [], },
    ],);

    expect(result.stored,).toBe(0,);
    expect(result.dropped,).toBe(GOSSIP_INSTANCE_PROJECTS_MAX_ENTRIES + 1,);
    expect(await listInstanceProjects(db, "prj-a",),).toEqual([],);
  });
});
