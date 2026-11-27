// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the restart reconciliation sweep of `request_results`.
 *
 * Seeds rows of every lifecycle status directly into an in-memory SQLite DB
 * (via `createTestDb()`) and asserts the sweep moves only the in-flight
 * rows to a terminal `failed` state, preserving every other column, and
 * that swept rows behave correctly for the two consumers: the polling
 * status read and the idempotency table backend.
 */

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { type Kysely, } from "kysely";
import { resolveInstanceSlug, } from "../config/state-dir";
import type { DB, } from "../db/schema";
import { createTableBackend, } from "../middleware/idempotency-table";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import {
  reconcileInterruptedRequests,
  RESTART_INTERRUPTED_REASON,
} from "./restart-reconcile";
import { createAsyncStore, } from "./store";

const T0 = "2026-11-27T00:00:00.000Z";

interface SeedRow {
  id: string;
  status: string;
  progress?: string;
  error?: string;
  response_status?: number;
  response_body?: string;
  started_at: string;
  completed_at?: string;
}

async function seedRow(db: Kysely<DB>, row: SeedRow,): Promise<void> {
  await db
    .insertInto("request_results",)
    .values({
      id: row.id,
      method: "POST",
      route_pattern: "/api/x",
      user_id: "user-1",
      status: row.status,
      progress: row.progress ?? null,
      response_status: row.response_status ?? null,
      response_headers: null,
      response_body: row.response_body ?? null,
      error: row.error ?? null,
      started_at: row.started_at,
      completed_at: row.completed_at ?? null,
      offloaded_at: null,
      offload_path: null,
    },)
    .execute();
}

async function readRawRow(
  db: Kysely<DB>,
  id: string,
): Promise<Record<string, unknown> | undefined> {
  const rows = await db
    .selectFrom("request_results",)
    .selectAll()
    .where("id", "=", id,)
    .execute();

  return rows[0];
}

describe("reconcileInterruptedRequests", () => {
  let fixture: TestDb;
  let db: Kysely<DB>;

  beforeEach(async () => {
    fixture = await createTestDb();
    db = fixture.db;
  },);

  afterEach(async () => {
    await destroyTestDb(fixture,);
  },);

  test("moves pending/in_progress rows to failed, preserves everything else", async () => {
    const now = new Date("2026-11-27T12:00:00.000Z",);
    const deferredProgress = JSON.stringify({ deferred: true, scheduledFor: 1234567890, },);
    const inFlightIds = ["p1", "ip1", "def1",];
    await seedRow(db, { id: "p1", status: "pending", started_at: "2026-11-27T11:00:00.000Z", },);
    await seedRow(db, { id: "ip1", status: "in_progress", started_at: "2026-11-27T11:01:00.000Z", },);
    await seedRow(db, {
      id: "def1",
      status: "in_progress",
      progress: deferredProgress,
      started_at: "2026-11-27T11:02:00.000Z",
    },);

    await seedRow(db, {
      id: "done1",
      status: "complete",
      response_status: 200,
      response_body: '{"ok":true}',
      started_at: "2026-11-27T11:03:00.000Z",
      completed_at: "2026-11-27T11:04:00.000Z",
    },);

    await seedRow(db, {
      id: "fail1",
      status: "failed",
      error: "pre-existing boom",
      started_at: "2026-11-27T11:05:00.000Z",
      completed_at: "2026-11-27T11:06:00.000Z",
    },);

    await seedRow(db, {
      id: "exp1",
      status: "expired",
      started_at: "2026-11-27T11:07:00.000Z",
      completed_at: "2026-11-27T11:08:00.000Z",
    },);

    const summary = await reconcileInterruptedRequests(db, { now: () => now, },);

    expect(summary,).toEqual({ interrupted: 3, },);
    for (const id of inFlightIds) {
      const row = await readRawRow(db, id,);
      expect(row?.status,).toBe("failed",);
      expect(row?.error,).toBe(RESTART_INTERRUPTED_REASON,);
      expect(row?.completed_at,).toBe("2026-11-27T12:00:00.000Z",);
    }

    const deferredRow = await readRawRow(db, "def1",);
    expect(deferredRow?.progress,).toBe(deferredProgress,);
    const untouched = await readRawRow(db, "p1",);
    expect(untouched?.started_at,).toBe("2026-11-27T11:00:00.000Z",);
    expect(untouched?.response_status,).toBeNull();
    expect(untouched?.response_body,).toBeNull();
    expect(untouched?.offloaded_at,).toBeNull();
    expect(untouched?.offload_path,).toBeNull();
    const doneRow = await readRawRow(db, "done1",);
    expect(doneRow?.status,).toBe("complete",);
    expect(doneRow?.response_body,).toBe('{"ok":true}',);
    expect(doneRow?.completed_at,).toBe("2026-11-27T11:04:00.000Z",);
    const failRow = await readRawRow(db, "fail1",);
    expect(failRow?.error,).toBe("pre-existing boom",);
    const expRow = await readRawRow(db, "exp1",);
    expect(expRow?.status,).toBe("expired",);
  });

  test("empty table yields zero interrupted", async () => {
    const summary = await reconcileInterruptedRequests(db, { instanceSlug: resolveInstanceSlug(), },);
    expect(summary,).toEqual({ interrupted: 0, },);
  });

  test("a second run is a no-op", async () => {
    const now = new Date("2026-11-27T12:00:00.000Z",);
    await seedRow(db, { id: "p1", status: "pending", started_at: "2026-11-27T11:00:00.000Z", },);
    await reconcileInterruptedRequests(db, { now: () => now, },);
    const second = await reconcileInterruptedRequests(db, { now: () => now, },);
    expect(second,).toEqual({ interrupted: 0, },);
    const row = await readRawRow(db, "p1",);
    expect(row?.completed_at,).toBe("2026-11-27T12:00:00.000Z",);
  });

  test("a swept row reads back as failed with the restart reason via the async store", async () => {
    const store = createAsyncStore(db,);
    try {
      store.track({ id: "swept", method: "POST", routePattern: "/api/x", userId: "user-1", },);
      await store.flush();
      await reconcileInterruptedRequests(db, { instanceSlug: resolveInstanceSlug(), },);
      await store.flush();
      const row = await store.read("swept",);
      expect(row?.status,).toBe("failed",);
      expect(row?.error,).toBe(RESTART_INTERRUPTED_REASON,);
    } finally {
      store.destroy();
    }
  });

  test("a swept in-flight row never becomes a replay entry for a post-restart backend", async () => {
    const store = createAsyncStore(db,);
    try {
      const backend1 = createTableBackend(60_000, store,);
      backend1.markInFlight("k", { method: "POST", route: "/api/x", userId: "user-1", },);
      await store.flush();
      await reconcileInterruptedRequests(db, { instanceSlug: resolveInstanceSlug(), },);
      // Post-restart: fresh backend, same DB (house hydration-test pattern).
      const backend2 = createTableBackend(60_000, store,);
      expect(backend2.get("k",),).toBeNull();
      await Promise.resolve();
      await Promise.resolve();
      await new Promise((resolve,) => setTimeout(resolve, 20,));
      await store.flush();
      // Neither an in-flight marker nor a replayed response, twice.
      expect(backend2.get("k",),).toBeNull();
    } finally {
      store.destroy();
    }
  });

  test("storage failures propagate to the caller", async () => {
    const failure = new Error("dead store",);
    const stub = {
      updateTable(): never {
        throw failure;
      },
    };

    await expect(
      reconcileInterruptedRequests(stub as unknown as Kysely<DB>,),
    ).rejects.toThrow("dead store",);
  });

  test("fails rows owned by the sweeping instance and ownerless rows", async () => {
    await seedRow(db, { id: "req-own", status: "in_progress", started_at: T0, },);
    await seedRow(db, { id: "req-orphan", status: "pending", started_at: T0, },);
    await db.updateTable("request_results",).set({ owner_slug: "instance-b", },)
      .where("id", "=", "req-own",).execute();

    const summary = await reconcileInterruptedRequests(db, { instanceSlug: "instance-b", },);

    expect(summary.interrupted,).toBe(2,);
    expect((await readRawRow(db, "req-own",))?.status,).toBe("failed",);
    expect((await readRawRow(db, "req-orphan",))?.status,).toBe("failed",);
  });

  test("leaves a sibling instance's rows untouched", async () => {
    await seedRow(db, { id: "req-sibling", status: "in_progress", started_at: T0, },);
    await db.updateTable("request_results",).set({ owner_slug: "instance-a", },)
      .where("id", "=", "req-sibling",).execute();

    const before = await readRawRow(db, "req-sibling",);

    const summary = await reconcileInterruptedRequests(db, { instanceSlug: "instance-b", },);

    expect(summary.interrupted,).toBe(0,);
    expect(await readRawRow(db, "req-sibling",),).toEqual(before,);
  });

  test("with instanceSlug null sweeps ownerless rows only", async () => {
    await seedRow(db, { id: "req-orphan", status: "pending", started_at: T0, },);
    await seedRow(db, { id: "req-sibling", status: "in_progress", started_at: T0, },);
    await db.updateTable("request_results",).set({ owner_slug: "instance-a", },)
      .where("id", "=", "req-sibling",).execute();

    const summary = await reconcileInterruptedRequests(db, { instanceSlug: null, },);

    expect(summary.interrupted,).toBe(1,);
    expect((await readRawRow(db, "req-orphan",))?.status,).toBe("failed",);
    expect((await readRawRow(db, "req-sibling",))?.status,).toBe("in_progress",);
  });

  test("the async store stamps the resolved instance slug on insert", async () => {
    const store = createAsyncStore(db,);
    const previous = { instance: process.env.LOOP_LORE_INSTANCE, };
    process.env.LOOP_LORE_INSTANCE = "instance-b";
    try {
      store.track({ id: "req-stamped", method: "POST", routePattern: "/api/x", userId: "user-1", },);
      store.complete("req-stamped", { userId: "user-1", }, { status: 200, headers: {}, body: "ok", },);
      await store.flush();
    } finally {
      if (previous.instance === undefined) {
        delete process.env.LOOP_LORE_INSTANCE;
      } else {
        process.env.LOOP_LORE_INSTANCE = previous.instance;
      }

      store.destroy();
    }

    expect((await readRawRow(db, "req-stamped",))?.owner_slug,).toBe("instance-b",);
  });

  test("the async store leaves owner_slug NULL when identity is unstable", async () => {
    const store = createAsyncStore(db,);
    const previous = { instance: process.env.LOOP_LORE_INSTANCE, port: process.env.PORT, };
    delete process.env.LOOP_LORE_INSTANCE;
    process.env.PORT = "0";
    try {
      store.track({ id: "req-unstable", method: "POST", routePattern: "/api/x", userId: "user-1", },);
      store.complete("req-unstable", { userId: "user-1", }, { status: 200, headers: {}, body: "ok", },);
      await store.flush();
    } finally {
      if (previous.instance === undefined) {
        delete process.env.LOOP_LORE_INSTANCE;
      } else {
        process.env.LOOP_LORE_INSTANCE = previous.instance;
      }

      if (previous.port === undefined) {
        delete process.env.PORT;
      } else {
        process.env.PORT = previous.port;
      }

      store.destroy();
    }

    expect((await readRawRow(db, "req-unstable",))?.owner_slug,).toBeNull();
  });
});

// ── Journaled-job carve-out ──────────────────────────────────

// A still-in-flight request row whose id also has a `background_jobs` row is
// a PARKED journaled job the `interrupted-jobs` sweep kept alive — it must
// stay `pending`. Without the journal row it fails as today. Per-test DB via
// `createTestDb`/`destroyTestDb` (see the resource contract at the top).
describe("reconcileInterruptedRequests background_jobs carve-out", () => {
  let fixture: TestDb;
  let db: Kysely<DB>;

  beforeEach(async () => {
    fixture = await createTestDb();
    db = fixture.db;
  },);

  afterEach(async () => {
    await destroyTestDb(fixture,);
  },);

  const seedInFlight = async (id: string,): Promise<void> => {
    await seedRow(db, { id, status: "pending", started_at: "2026-11-27T11:00:00.000Z", },);
  };

  const seedJournalRow = async (id: string,): Promise<void> => {
    await db.insertInto("background_jobs",).values({
      id,
      kind: "video",
      owner_id: "user-1",
      owner_slug: null,
      status: "pending",
      payload: "{}",
      created_at: "2026-11-27T11:00:00.000Z",
      updated_at: "2026-11-27T11:00:00.000Z",
    },).execute();
  };

  test("an in-flight row mirrored by a background_jobs row stays pending", async () => {
    await seedInFlight("carve-parked",);
    await seedJournalRow("carve-parked",);
    await seedInFlight("carve-run",);

    const summary = await reconcileInterruptedRequests(db,);
    // Only the un-mirrored row is failed.
    expect(summary.interrupted,).toBe(1,);

    const parked = await readRawRow(db, "carve-parked",);
    expect(parked?.status,).toBe("pending",);
    expect(parked?.error,).toBeNull();
    const run = await readRawRow(db, "carve-run",);
    expect(run?.status,).toBe("failed",);
    expect(run?.error,).toBe(RESTART_INTERRUPTED_REASON,);
  });

  test("without a journal row the sweep fails the row as today", async () => {
    await seedInFlight("carve-plain",);
    const summary = await reconcileInterruptedRequests(db,);
    expect(summary.interrupted,).toBe(1,);
    expect((await readRawRow(db, "carve-plain",))?.status,).toBe("failed",);
  });
});
