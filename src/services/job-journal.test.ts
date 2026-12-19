// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the durable background-job journal (`background_jobs`).
 *
 * Resource contract: every test owns a per-test in-memory DB via
 * `createTestDb()` in `beforeEach` + `destroyTestDb(fixture)` in
 * `afterEach`; the module-level journal is wired per test and unwired in
 * `afterEach`; env mutations (LOOP_LORE_INSTANCE / PORT) are restored on
 * every exit path. Unique job ids per test — no ordering dependence.
 */
import { afterEach, beforeEach, describe, expect, jest, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import {
  BACKGROUND_JOB_KINDS,
  createJobJournal,
  type JobJournal,
  setJobJournal,
} from "./job-journal";
import { listJournaledJobs, } from "./job-journal-recovery";

async function readRow(db: Kysely<DB>, id: string,): Promise<Record<string, unknown> | undefined> {
  const rows = await db.selectFrom("background_jobs",).selectAll().where("id", "=", id,).execute();
  return rows[0];
}

describe("BACKGROUND_JOB_KINDS", () => {
  test("pins the journaled store kinds", () => {
    expect([...BACKGROUND_JOB_KINDS,],).toEqual(["video", "matting", "builder_run", "export_sse",],);
  });
});

describe("createJobJournal", () => {
  let fixture: TestDb;
  let db: Kysely<DB>;
  let journal: JobJournal;

  beforeEach(async () => {
    fixture = await createTestDb();
    db = fixture.db;
    journal = createJobJournal(db,);
    setJobJournal(journal,);
  },);

  afterEach(async () => {
    setJobJournal(undefined,);
    await destroyTestDb(fixture,);
  },);

  test("put inserts a row then a second put replaces its payload", async () => {
    journal.put({ id: "j-1", kind: "video", ownerId: "user-1", status: "pending", payload: { a: 1, }, },);
    journal.put({
      id: "j-1",
      kind: "video",
      ownerId: "user-1",
      status: "pending",
      payload: { a: 2, deferred: true, },
    },);

    await journal.flush();

    const row = await readRow(db, "j-1",);
    expect(row?.payload,).toBe(JSON.stringify({ a: 2, deferred: true, },),);
  });

  test("put followed by an immediate release leaves no row behind", async () => {
    journal.put({ id: "j-2", kind: "video", ownerId: "user-1", status: "pending", payload: {}, },);
    journal.release("j-2", "video",);
    await journal.flush();

    expect(await readRow(db, "j-2",),).toBeUndefined();
  });

  test("flush drains writes enqueued while an earlier drain is in flight", async () => {
    jest.useFakeTimers();
    try {
      journal.put({ id: "j-2b", kind: "video", ownerId: "user-1", status: "pending", payload: { round: 1, }, },);
      const flushed = journal.flush();
      journal.put({
        id: "j-2b",
        kind: "video",
        ownerId: "user-1",
        status: "pending",
        payload: { round: 2, },
      },);

      journal.release("j-2b", "video",);

      await flushed;

      // The drain applied the upsert then the release in queue order, and
      // settled without any timer having to fire (the old flush polled on a
      // fresh 5 ms timer per round, which never fires under fake timers).
      expect(await readRow(db, "j-2b",),).toBeUndefined();
      expect(jest.getTimerCount(),).toBe(0,);
    } finally {
      jest.useRealTimers();
    }
  });

  test("put stamps owner_slug from LOOP_LORE_INSTANCE", async () => {
    const previous = process.env.LOOP_LORE_INSTANCE;
    process.env.LOOP_LORE_INSTANCE = "journal-instance";
    try {
      journal.put({ id: "j-3", kind: "video", ownerId: "user-1", status: "pending", payload: {}, },);
      await journal.flush();
    } finally {
      if (previous === undefined) { delete process.env.LOOP_LORE_INSTANCE; }
      else { process.env.LOOP_LORE_INSTANCE = previous; }
    }

    expect((await readRow(db, "j-3",))?.owner_slug,).toBe("journal-instance",);
  });

  test("put leaves owner_slug NULL when identity is unstable", async () => {
    const previous = { instance: process.env.LOOP_LORE_INSTANCE, port: process.env.PORT, };
    delete process.env.LOOP_LORE_INSTANCE;
    process.env.PORT = "0";
    try {
      journal.put({ id: "j-4", kind: "video", ownerId: "user-1", status: "pending", payload: {}, },);
      await journal.flush();
    } finally {
      if (previous.instance === undefined) { delete process.env.LOOP_LORE_INSTANCE; }
      else { process.env.LOOP_LORE_INSTANCE = previous.instance; }

      if (previous.port === undefined) { delete process.env.PORT; }
      else { process.env.PORT = previous.port; }
    }

    expect((await readRow(db, "j-4",))?.owner_slug,).toBeNull();
  });

  test("a non-serializable payload is skipped and logged, never thrown", async () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => journal.put({ id: "j-5", kind: "video", ownerId: "user-1", status: "pending", payload: cyclic, },)).not
      .toThrow();

    await journal.flush();

    expect(await readRow(db, "j-5",),).toBeUndefined();
  });

  test("a failing database is logged and dropped, never thrown", async () => {
    const hostile = {
      insertInto: () => {
        throw new Error("dead store",);
      },
    } as unknown as Kysely<DB>;

    const failing = createJobJournal(hostile,);

    expect(() => failing.put({ id: "j-6", kind: "video", ownerId: "user-1", status: "pending", payload: {}, },)).not
      .toThrow();

    await failing.flush();
  });

  test("listJournaledJobs returns own and ownerless rows, skips a sibling's", async () => {
    await db.insertInto("background_jobs",).values({
      id: "own-1",
      kind: "video",
      owner_id: "user-1",
      owner_slug: "journal-instance",
      status: "pending",
      payload: "{}",
      created_at: "2026-11-27T00:00:02.000Z",
      updated_at: "2026-11-27T00:00:02.000Z",
    },).execute();

    await db.insertInto("background_jobs",).values({
      id: "ownerless-1",
      kind: "video",
      owner_id: "user-2",
      owner_slug: null,
      status: "pending",
      payload: "{}",
      created_at: "2026-11-27T00:00:01.000Z",
      updated_at: "2026-11-27T00:00:01.000Z",
    },).execute();

    await db.insertInto("background_jobs",).values({
      id: "sibling-1",
      kind: "video",
      owner_id: "user-3",
      owner_slug: "sibling-instance",
      status: "pending",
      payload: "{}",
      created_at: "2026-11-27T00:00:00.000Z",
      updated_at: "2026-11-27T00:00:00.000Z",
    },).execute();

    const rows = await listJournaledJobs(db, { instanceSlug: "journal-instance", },);
    expect(rows.map((row,) => row.id),).toEqual(["ownerless-1", "own-1",],);
  });
});
