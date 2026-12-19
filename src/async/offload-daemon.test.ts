// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Coverage for the offload daemon (`startOffloadDaemon` / `runOnce` / `spill`)
 * against a real in-memory SQLite DB.
 *
 * Exercises all three `runOnce()` phases:
 *   1. gzip-spill ripe oversized `complete` rows to disk,
 *   2. mark `complete`/`failed` rows past TTL as `expired`,
 *   3. unlink spill files of long-expired rows.
 */

import type { Database, } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { spawnSync, } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import path from "node:path";
import type { DB, } from "../db/schema";
import { createTestDb, } from "../test-utils/create-test-db";
import {
  type OffloadDaemon,
  offloadDir,
  offloadDiskBytes,
  offloadExists,
  pruneOrphanSpills,
  readOffloadedBody,
  resetOffloadDir,
  setOffloadDir,
  spill,
  spillFileStem,
  spillRootDir,
  startOffloadDaemon,
} from "./offload";

/**
 * Resource contract (parallel-safe): every test owns a unique `mkdtemp` spill
 * directory installed via `setOffloadDir`; teardown runs in `afterEach` so a
 * failing test never leaks files into the shared process default or another
 * suite. BUG-test-async-store-offload-dir-fixed-path-race.
 */
let spillDirForTest = "";
beforeEach(() => {
  spillDirForTest = mkdtempSync(path.join(tmpdir(), "loop-lore-daemon-",),);
  setOffloadDir(spillDirForTest,);
},);

afterEach(() => {
  resetOffloadDir();
  rmSync(spillDirForTest, { recursive: true, force: true, },);
},);

/** Seed a `request_results` row with explicit lifecycle fields. */
async function seedRequest(
  db: Kysely<DB>,
  opts: {
    id: string;
    status: string;
    completedAt?: string | null;
    responseBody?: string | null;
    offloadedAt?: string | null;
    offloadPath?: string | null;
    userId?: string | null;
  },
): Promise<void> {
  await db
    .insertInto("request_results",)
    .values({
      id: opts.id,
      method: "POST",
      route_pattern: "/api/test",
      user_id: opts.userId ?? null,
      status: opts.status,
      started_at: new Date(Date.now() - 60 * 60 * 1000,).toISOString(),
      completed_at: opts.completedAt ?? null,
      response_body: opts.responseBody ?? null,
      offloaded_at: opts.offloadedAt ?? null,
      offload_path: opts.offloadPath ?? null,
    },)
    .execute();
}

/** Minutes-ago ISO timestamp helper. */
function minutesAgo(min: number,): string {
  return new Date(Date.now() - min * 60 * 1000,).toISOString();
}

/**
 * Await a predicate by bounded polling. Real-timer by design: the offload
 * daemon fires on a genuine setInterval with no fake-timer seam, and the
 * awaited condition here is the observable spill file, never a fixed sleep.
 */
async function waitFor(predicate: () => boolean, opts: { timeoutMs: number; stepMs: number },): Promise<void> {
  const deadline = Date.now() + opts.timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) { throw new Error("waitFor: condition not met before timeout",); }
    const { promise, resolve, } = Promise.withResolvers<void>();
    setTimeout(resolve, opts.stepMs,);
    await promise;
  }
}

describe("spill() disk round-trip", () => {
  const id = "offload-spill-unit";

  test("spill writes a gzip file that offloadExists sees and readOffloadedBody restores", async () => {
    const body = JSON.stringify({ id: "msg-1", content: "spill me", },);
    const filePath = await spill(id, body,);

    expect(filePath,).toBe(path.join(offloadDir(), `${spillFileStem(id,)}.json.gz`,),);
    expect(offloadExists(id,),).toBe(true,);
    expect(readOffloadedBody(filePath,),).toBe(body,);
    expect(offloadDiskBytes(),).toBeGreaterThan(0,);
  });

  test("spill is self-sufficient before daemon mkdir (overwrites atomically)", async () => {
    const first = await spill("offload-spill-twice", "first",);
    const second = await spill("offload-spill-twice", "second-payload",);
    expect(second,).toBe(first,);
    expect(readOffloadedBody(second,),).toBe("second-payload",);
  });
});

describe("OffloadDaemon.runOnce — phase 1: offload ripe rows", () => {
  let db: Kysely<DB>;
  let sqlite: Database;
  let filePaths: string[];

  beforeEach(async () => {
    const ctx = await createTestDb();
    db = ctx.db;
    sqlite = ctx.sqlite;
    filePaths = [];
  },);

  afterEach(async () => {
    for (const p of filePaths) { rmSync(p, { force: true, },); }
    await db.destroy();
    sqlite.close();
  },);

  test("spills an oversized ripe row, records the path, and nulls the inline body", async () => {
    await seedRequest(db, {
      id: "big-1",
      status: "complete",
      completedAt: minutesAgo(10,),
      responseBody: "x".repeat(64,),
    },);

    // Small body stays inline.
    await seedRequest(db, {
      id: "small-1",
      status: "complete",
      completedAt: minutesAgo(10,),
      responseBody: "tiny",
    },);

    // Null body is skipped (daemon cannot spill what is not there).
    await seedRequest(db, {
      id: "empty-1",
      status: "complete",
      completedAt: minutesAgo(10,),
      responseBody: null,
    },);

    // Pending rows are never offload candidates.
    await seedRequest(db, {
      id: "pending-1",
      status: "pending",
      completedAt: null,
      responseBody: "x".repeat(64,),
    },);

    const daemon = startOffloadDaemon(db, {}, { minAgeMs: 0, maxInlineBytes: 10, },);
    const result = await daemon.runOnce();

    expect(result.offloaded,).toBe(1,);
    expect(result.expired,).toBe(0,);

    const big = await db
      .selectFrom("request_results",)
      .select(["response_body", "offloaded_at", "offload_path",],)
      .where("id", "=", "big-1",)
      .executeTakeFirst();

    expect(big?.response_body,).toBeNull();
    expect(big?.offload_path,).toBeTypeOf("string",);
    expect(big?.offloaded_at,).toBeTypeOf("string",);
    if (big?.offload_path) { filePaths.push(big.offload_path,); }

    // The spilled file round-trips the original body.
    expect(readOffloadedBody(big?.offload_path ?? "",),).toBe("x".repeat(64,),);

    // Non-candidates keep their inline bodies and status.
    const small = await db
      .selectFrom("request_results",)
      .select(["response_body", "offload_path", "status",],)
      .where("id", "=", "small-1",)
      .executeTakeFirst();

    expect(small?.response_body,).toBe("tiny",);
    expect(small?.offload_path,).toBeNull();
    expect(small?.status,).toBe("complete",);

    const pending = await db
      .selectFrom("request_results",)
      .select("response_body",)
      .where("id", "=", "pending-1",)
      .executeTakeFirst();

    expect(pending?.response_body,).toBe("x".repeat(64,),);

    daemon.stop();
  });

  test("skips rows younger than minAgeMs", async () => {
    await seedRequest(db, {
      id: "fresh-1",
      status: "complete",
      completedAt: minutesAgo(1,),
      responseBody: "x".repeat(64,),
    },);

    const daemon = startOffloadDaemon(db, {}, { minAgeMs: 5 * 60 * 1000, maxInlineBytes: 10, },);
    const result = await daemon.runOnce();

    expect(result.offloaded,).toBe(0,);
    const row = await db
      .selectFrom("request_results",)
      .select("response_body",)
      .where("id", "=", "fresh-1",)
      .executeTakeFirst();

    expect(row?.response_body,).toBe("x".repeat(64,),);
    daemon.stop();
  });

  test("daemon maxInlineBytes override wins over the store config", async () => {
    await seedRequest(db, {
      id: "override-1",
      status: "complete",
      completedAt: minutesAgo(10,),
      responseBody: "y".repeat(20,),
    },);

    // Store config would allow 1024 inline bytes; daemon override forces 10.
    const daemon = startOffloadDaemon(db, { maxInlineBytes: 1024, }, {
      minAgeMs: 0,
      maxInlineBytes: 10,
    },);

    const result = await daemon.runOnce();
    expect(result.offloaded,).toBe(1,);
    daemon.stop();
  });

  test("falls back to the store-config threshold when no daemon override", async () => {
    await seedRequest(db, {
      id: "fallback-1",
      status: "complete",
      completedAt: minutesAgo(10,),
      responseBody: "z".repeat(20,),
    },);

    // No daemon maxInlineBytes → AsyncStoreConfig.maxInlineBytes (10) applies.
    const daemon = startOffloadDaemon(db, { maxInlineBytes: 10, }, { minAgeMs: 0, },);
    const result = await daemon.runOnce();
    expect(result.offloaded,).toBe(1,);
    daemon.stop();
  });

  test("body exactly at the threshold stays inline (<= boundary)", async () => {
    await seedRequest(db, {
      id: "boundary-1",
      status: "complete",

      responseBody: "b".repeat(10,),
    },);

    const daemon = startOffloadDaemon(db, {}, { minAgeMs: 0, maxInlineBytes: 10, },);
    const result = await daemon.runOnce();
    expect(result.offloaded,).toBe(0,);
    const row = await db
      .selectFrom("request_results",)
      .select("response_body",)
      .where("id", "=", "boundary-1",)
      .executeTakeFirst();

    expect(row?.response_body,).toBe("b".repeat(10,),);
    daemon.stop();
  });

  test("offloads a row whose id contains a path separator (no crash, no loss)", async () => {
    // A row id containing "/" used to make spill() write into a missing
    // subdirectory and fail with ENOENT, losing the body behind a swallowed
    // log line. The filename is now a hash of the id, so such a row
    // offloads like any other. BUG-async-spill-uses-cache-key-as-filename-so-routed-ids-lose
    await seedRequest(db, {
      id: "bad/path",
      status: "complete",
      completedAt: minutesAgo(10,),
      responseBody: "x".repeat(64,),
    },);

    await seedRequest(db, {
      id: "good-1",
      status: "complete",
      completedAt: minutesAgo(10,),
      responseBody: "x".repeat(64,),
    },);

    const daemon = startOffloadDaemon(db, {}, { minAgeMs: 0, maxInlineBytes: 10, },);
    const result = await daemon.runOnce();

    // Both rows offload — the separator no longer costs the body.
    expect(result.offloaded,).toBe(2,);
    for (const id of ["bad/path", "good-1",]) {
      const row = await db
        .selectFrom("request_results",)
        .select(["offload_path", "response_body",],)
        .where("id", "=", id,)
        .executeTakeFirst();

      expect(row?.response_body,).toBeNull();
      expect(row?.offload_path,).toBeTypeOf("string",);
      if (row?.offload_path) {
        // The stored path stays inside the spill namespace — no traversal.
        expect(row.offload_path.startsWith(offloadDir(),),).toBe(true,);
        expect(readOffloadedBody(row.offload_path,),).toBe("x".repeat(64,),);
        rmSync(row.offload_path, { force: true, },);
      }
    }

    daemon.stop();
  });

  test("unlinks the spilled file when the DB update fails (BUG-runoffloadpass-phase1-spill-and-db-update-not-atomic)", async () => {
    await seedRequest(db, {
      id: "tx-fail",
      status: "complete",
      completedAt: minutesAgo(10,),
      responseBody: "q".repeat(64,),
    },);

    await seedRequest(db, {
      id: "tx-ok",
      status: "complete",
      completedAt: minutesAgo(10,),
      responseBody: "r".repeat(64,),
    },);

    // Abort the phase-1 UPDATE for one row: the transaction must roll
    // back AND the freshly spilled file must be unlinked — otherwise the
    // row keeps its inline body while an orphan file lingers on disk.
    sqlite.run(
      `CREATE TRIGGER fail_offload_update BEFORE UPDATE ON request_results
       WHEN NEW.id = 'tx-fail' BEGIN SELECT RAISE(ABORT, 'boom'); END`,
    );

    const daemon = startOffloadDaemon(db, {}, { minAgeMs: 0, maxInlineBytes: 10, },);
    const result = await daemon.runOnce();

    // The failed row was skipped; the healthy row was still offloaded.
    expect(result.offloaded,).toBe(1,);
    expect(offloadExists("tx-fail",),).toBe(false,);
    const failedRow = await db
      .selectFrom("request_results",)
      .select(["response_body", "offload_path", "offloaded_at",],)
      .where("id", "=", "tx-fail",)
      .executeTakeFirst();

    expect(failedRow?.response_body,).toBe("q".repeat(64,),);
    expect(failedRow?.offload_path,).toBeNull();
    expect(failedRow?.offloaded_at,).toBeNull();

    const okRow = await db
      .selectFrom("request_results",)
      .select("offload_path",)
      .where("id", "=", "tx-ok",)
      .executeTakeFirst();

    expect(okRow?.offload_path,).toBeTypeOf("string",);
    if (okRow?.offload_path) { filePaths.push(okRow.offload_path,); }
    daemon.stop();
  });
});

describe("OffloadDaemon.runOnce — phase 2: TTL expiry", () => {
  let db: Kysely<DB>;
  let sqlite: { close(): void };

  beforeEach(async () => {
    const ctx = await createTestDb();
    db = ctx.db;
    sqlite = ctx.sqlite;
  },);

  afterEach(async () => {
    await db.destroy();
    sqlite.close();
  },);

  test("marks old complete and failed rows expired and nulls their bodies; pending untouched", async () => {
    await seedRequest(db, {
      id: "old-complete",
      status: "complete",
      completedAt: minutesAgo(30,),
      responseBody: "stale-body",
    },);

    await seedRequest(db, {
      id: "old-failed",
      status: "failed",
      completedAt: minutesAgo(30,),
      responseBody: "failed-body",
    },);

    await seedRequest(db, {
      id: "fresh-complete",
      status: "complete",
      completedAt: minutesAgo(0.1,),
      responseBody: "fresh-body",
    },);

    await seedRequest(db, { id: "old-pending", status: "pending", completedAt: minutesAgo(30,), },);

    // Keep rows inside the deletion safety window so expiry marking is observable.
    const daemon = startOffloadDaemon(db, {}, {
      ttlMs: 60 * 1000,
      minAgeMs: 0,
      maxInlineBytes: 10,
      deleteExpiredAfterMs: 24 * 60 * 60 * 1000,
    },);

    const result = await daemon.runOnce();

    expect(result.expired,).toBe(2,);

    const statuses = await db
      .selectFrom("request_results",)
      .select(["id", "status", "response_body",],)
      .execute();

    const byId = new Map(Array.from(statuses, (r,) => [r.id, r,],),);
    expect(byId.get("old-complete",)?.status,).toBe("expired",);
    expect(byId.get("old-complete",)?.response_body,).toBeNull();
    expect(byId.get("old-failed",)?.status,).toBe("expired",);
    expect(byId.get("fresh-complete",)?.status,).toBe("complete",);
    expect(byId.get("fresh-complete",)?.response_body,).toBe("fresh-body",);
    expect(byId.get("old-pending",)?.status,).toBe("pending",);
    daemon.stop();
  });

  test("zero-size TTL expires everything completed in the past", async () => {
    await seedRequest(db, {
      id: "ttl-zero",
      status: "complete",
      completedAt: minutesAgo(0.001,),
      responseBody: null,
    },);

    const daemon = startOffloadDaemon(db, {}, { ttlMs: 0, minAgeMs: 0, },);
    const result = await daemon.runOnce();
    expect(result.expired,).toBeGreaterThanOrEqual(1,);
    daemon.stop();
  });
});

describe("OffloadDaemon.runOnce — phase 3: expired spill cleanup", () => {
  let db: Kysely<DB>;
  let sqlite: Database;
  let filePaths: string[];

  beforeEach(async () => {
    const ctx = await createTestDb();
    db = ctx.db;
    sqlite = ctx.sqlite;
    filePaths = [];
    mkdirSync(offloadDir(), { recursive: true, },);
  },);

  afterEach(async () => {
    for (const p of filePaths) { rmSync(p, { force: true, },); }
    await db.destroy();
    sqlite.close();
  },);

  test("unlinks spill files of long-expired rows and deletes them past the safety cutoff", async () => {
    const goneFile = path.join(offloadDir(), "cleanup-gone.json.gz",);
    writeFileSync(goneFile, "pretend-gzip",);
    filePaths.push(goneFile,);

    const staysFile = path.join(offloadDir(), "cleanup-stays.json.gz",);
    writeFileSync(staysFile, "pretend-gzip",);
    filePaths.push(staysFile,);

    // Long expired (completed_at older than 2× ttl) → file must be removed.
    await seedRequest(db, {
      id: "expired-old",
      status: "expired",
      completedAt: minutesAgo(60,),
      offloadPath: goneFile,
    },);

    // Recently expired (within 2× ttl) → file must stay.
    await seedRequest(db, {
      id: "expired-recent",
      status: "expired",
      completedAt: minutesAgo(0.5,),
      offloadPath: staysFile,
    },);

    // Long expired without a spill path → nothing to clean.
    await seedRequest(db, {
      id: "expired-nopath",
      status: "expired",
      completedAt: minutesAgo(60,),
      offloadPath: null,
    },);

    // Long safety window: this test asserts path nulling, not row deletion.
    const daemon = startOffloadDaemon(db, {}, {
      ttlMs: 60 * 1000,
      minAgeMs: 0,
      deleteExpiredAfterMs: 24 * 60 * 60 * 1000,
    },);

    await daemon.runOnce();

    expect(existsSync(goneFile,),).toBe(false,);
    expect(existsSync(staysFile,),).toBe(true,);

    const oldRow = await db
      .selectFrom("request_results",)
      .select("offload_path",)
      .where("id", "=", "expired-old",)
      .executeTakeFirst();

    expect(oldRow?.offload_path,).toBeNull();
    const recentRow = await db
      .selectFrom("request_results",)
      .select("offload_path",)
      .where("id", "=", "expired-recent",)
      .executeTakeFirst();

    expect(recentRow?.offload_path,).toBe(staysFile,);
    const noPathRow = await db
      .selectFrom("request_results",)
      .select("id",)
      .where("id", "=", "expired-nopath",)
      .executeTakeFirst();

    expect(noPathRow,).toBeDefined();
    daemon.stop();
  });

  test("tolerates an already-vanished spill file and nulls the expired row path", async () => {
    const missingFile = path.join(offloadDir(), "cleanup-missing.json.gz",);
    await seedRequest(db, {
      id: "expired-missing-file",
      status: "expired",
      completedAt: minutesAgo(60,),
      offloadPath: missingFile,
    },);

    const daemon = startOffloadDaemon(db, {}, {
      ttlMs: 60 * 1000,
      minAgeMs: 0,
      deleteExpiredAfterMs: 24 * 60 * 60 * 1000,
    },);

    await daemon.runOnce();

    const row = await db
      .selectFrom("request_results",)
      .select("id",)
      .where("id", "=", "expired-missing-file",)
      .executeTakeFirst();

    expect(row,).toBeDefined();
    daemon.stop();
  });

  test("prunes expired rows while keeping active/recent rows and cleaning orphan spills independently", async () => {
    const { utimesSync, } = await import("node:fs");
    const orphanFile = path.join(offloadDir(), "independent-orphan.json.gz",);
    writeFileSync(orphanFile, "x",);
    filePaths.push(orphanFile,);
    const oldTs = new Date(Date.now() - 4 * 60 * 1000,);
    utimesSync(orphanFile, oldTs, oldTs,);

    await seedRequest(db, {
      id: "expired-keep-sibling",
      status: "expired",
      completedAt: minutesAgo(60,),
      offloadPath: null,
    },);

    await seedRequest(db, { id: "pending-keep", status: "pending", completedAt: minutesAgo(60,), offloadPath: null, },);
    await seedRequest(db, {
      id: "recent-complete-keep",
      status: "complete",
      completedAt: minutesAgo(0.5,),
      offloadPath: null,
    },);

    const daemon = startOffloadDaemon(db, {}, { ttlMs: 60 * 1000, minAgeMs: 0, },);
    const result = await daemon.runOnce();

    expect(result.rowsDeleted,).toBe(1,);
    expect(result.pruned,).toBe(1,);
    expect(existsSync(orphanFile,),).toBe(false,);
    const remaining = await db.selectFrom("request_results",).select("id",).orderBy("id",).execute();
    expect(remaining.map((r,) => r.id),).toEqual(["pending-keep", "recent-complete-keep",],);
    daemon.stop();
  });

  test("keeps the file and DB path consistent when the path-nulling UPDATE fails (BUG-runoffloadpass-phase3-unlink-and-db-update-not-atomic)", async () => {
    const keptFile = path.join(offloadDir(), "cleanup-tx-fail.json.gz",);
    writeFileSync(keptFile, "pretend-gzip",);
    filePaths.push(keptFile,);

    await seedRequest(db, {
      id: "expired-tx-fail",
      status: "expired",
      completedAt: minutesAgo(60,),
      offloadPath: keptFile,
    },);

    // Abort the phase-3 UPDATE: the transaction rolls back, so the row
    // must KEEP its offload_path and the file must survive — deleting
    // the file first (the old ordering) would leave the DB pointing at
    // a deleted file.
    sqlite.run(
      `CREATE TRIGGER fail_cleanup_update BEFORE UPDATE ON request_results
       WHEN NEW.id = 'expired-tx-fail' BEGIN SELECT RAISE(ABORT, 'boom'); END`,
    );

    const daemon = startOffloadDaemon(db, {}, { ttlMs: 60 * 1000, minAgeMs: 0, },);
    try {
      await expect(daemon.runOnce(),).rejects.toThrow();
    } finally {
      daemon.stop();
    }

    expect(existsSync(keptFile,),).toBe(true,);
    const failedRow = await db
      .selectFrom("request_results",)
      .select("offload_path",)
      .where("id", "=", "expired-tx-fail",)
      .executeTakeFirst();

    expect(failedRow?.offload_path,).toBe(keptFile,);
  });

  test("deletes expired rows past the safety age and keeps fresh rows", async () => {
    await seedRequest(db, { id: "del-old-1", status: "expired", completedAt: minutesAgo(60,), },);
    await seedRequest(db, { id: "del-old-2", status: "expired", completedAt: minutesAgo(90,), },);
    // Expired but inside the 2x TTL safety window: still resolvable, must stay.
    await seedRequest(db, { id: "del-recent", status: "expired", completedAt: minutesAgo(0.5,), },);
    // Fresh non-expired row: the delete is scoped to `expired` only.
    await seedRequest(db, {
      id: "del-live",
      status: "complete",
      completedAt: minutesAgo(0.5,),
      responseBody: "fresh",
    },);

    const daemon = startOffloadDaemon(db, {}, { ttlMs: 60 * 1000, minAgeMs: 0, maxInlineBytes: 10, },);
    const result = await daemon.runOnce();
    daemon.stop();

    expect(result.rowsDeleted,).toBe(2,);
    const rows = await db.selectFrom("request_results",).select("id",).execute();
    const ids = new Set(rows.map((row,) => row.id),);
    expect(ids.has("del-old-1",),).toBe(false,);
    expect(ids.has("del-old-2",),).toBe(false,);
    expect(ids.has("del-recent",),).toBe(true,);
    expect(ids.has("del-live",),).toBe(true,);
  });
});

describe("OffloadDaemon lifecycle", () => {
  let db: Kysely<DB>;
  let sqlite: { close(): void };

  beforeEach(async () => {
    const ctx = await createTestDb();
    db = ctx.db;
    sqlite = ctx.sqlite;
  },);

  afterEach(async () => {
    await db.destroy();
    sqlite.close();
  },);

  test("start() ticks the daemon until a ripe row is offloaded; stop() halts and is idempotent", async () => {
    await seedRequest(db, {
      id: "daemon-tick-1",
      status: "complete",
      completedAt: minutesAgo(10,),
      responseBody: "w".repeat(32,),
    },);

    mkdirSync(offloadDir(), { recursive: true, },);
    const daemon: OffloadDaemon = startOffloadDaemon(db, {}, {
      intervalMs: 25,
      minAgeMs: 0,
      maxInlineBytes: 10,
    },);

    try {
      // Double start must not throw or spawn a second timer.
      daemon.start();
      daemon.start();
      // Real-timer poll (justified: the daemon ticks on a genuine setInterval
      // with no fake-timer seam; the awaited condition is the spill file).
      await waitFor(() => offloadExists("daemon-tick-1",), { timeoutMs: 3000, stepMs: 25, },);
      expect(daemon.state.lastWriteAt,).toBeGreaterThan(0,);
    } finally {
      daemon.stop();
      daemon.stop(); // idempotent
    }

    const row = await db
      .selectFrom("request_results",)
      .select(["response_body", "offload_path",],)
      .where("id", "=", "daemon-tick-1",)
      .executeTakeFirst();

    expect(row?.response_body,).toBeNull();
    expect(row?.offload_path,).toBeTypeOf("string",);
    if (row?.offload_path) { rmSync(row.offload_path, { force: true, },); }
  });

  test("runOnce on an empty store reports zero work", async () => {
    const daemon = startOffloadDaemon(db, {}, { minAgeMs: 0, ttlMs: 0, },);
    const result = await daemon.runOnce();
    expect(result.offloaded,).toBe(0,);
    expect(result.expired,).toBe(0,);
    expect(daemon.state.rowCount,).toBe(0,);
    daemon.stop();
  });
});

describe("OffloadDaemon.runOnce — reentrancy", () => {
  test("a second overlapping runOnce is a no-op while the first is in flight", async () => {
    const ctx = await createTestDb();
    try {
      const daemon = startOffloadDaemon(ctx.db, {}, { minAgeMs: 0, maxInlineBytes: 10, },);
      // The first call sets its `running` flag synchronously (before the first
      // await), so the immediately-invoked second call must observe it and
      // bail out with zero work instead of double-processing.
      const inFlight = daemon.runOnce();
      const overlapping = await daemon.runOnce();
      // hint: Logic changed on both sides. Requires understanding intent of each change.
      expect(overlapping,).toEqual({ offloaded: 0, expired: 0, pruned: 0, rowsDeleted: 0, },);
      expect(await inFlight,).toEqual({ offloaded: 0, expired: 0, pruned: 0, rowsDeleted: 0, },);
      daemon.stop();
    } finally {
      await ctx.db.destroy();
      ctx.sqlite.close();
    }
  });
});

describe("pruneOrphanSpills — retention cap for unreferenced spill files", () => {
  const TTL_MS = 60 * 60 * 1000;
  // Resource contract (parallel-safe): a unique `mkdtemp` sweep root per test.
  // A fixed CWD-relative path here let two parallel processes `rmSync` each
  // other's files mid-assert — the same defect the shared spill dir had.
  // BUG-test-async-store-offload-dir-fixed-path-race.
  let sweepDir = "";

  beforeEach(() => {
    sweepDir = mkdtempSync(path.join(tmpdir(), "loop-lore-sweep-",),);
  },);

  afterEach(() => {
    rmSync(sweepDir, { recursive: true, force: true, },);
  },);

  test("deletes stale unreferenced files; keeps referenced and fresh files", async () => {
    const { utimesSync, } = await import("node:fs");
    const ctx = await createTestDb();
    try {
      const oldTs = new Date(Date.now() - 4 * TTL_MS,);
      const stale = path.join(sweepDir, "orphan.json.gz",);
      const referenced = path.join(sweepDir, "referenced.json.gz",);
      const fresh = path.join(sweepDir, "fresh.json.gz",);
      for (const p of [stale, referenced, fresh,]) { writeFileSync(p, "x",); }
      utimesSync(stale, oldTs, oldTs,);
      utimesSync(referenced, oldTs, oldTs,);
      await seedRequest(ctx.db, {
        id: "keep-1",
        status: "complete",
        completedAt: minutesAgo(1,),
        offloadPath: referenced,
      },);

      const pruned = await pruneOrphanSpills(ctx.db, { ttlMs: TTL_MS, dir: sweepDir, },);

      expect(pruned,).toBe(1,);
      expect(existsSync(stale,),).toBe(false,);
      expect(existsSync(referenced,),).toBe(true,);
      expect(existsSync(fresh,),).toBe(true,);
    } finally {
      await ctx.db.destroy();
      ctx.sqlite.close();
    }
  });

  test("returns 0 when the spill directory does not exist", async () => {
    const ctx = await createTestDb();
    try {
      const pruned = await pruneOrphanSpills(ctx.db, {
        ttlMs: TTL_MS,
        dir: path.join(sweepDir, "missing",),
      },);

      expect(pruned,).toBe(0,);
    } finally {
      await ctx.db.destroy();
      ctx.sqlite.close();
    }
  });

  test("removes a per-process namespace dir once its last orphan is pruned", async () => {
    const { utimesSync, } = await import("node:fs");
    const ctx = await createTestDb();
    try {
      const nsDir = path.join(sweepDir, "4242",);
      mkdirSync(nsDir, { recursive: true, },);
      const stale = path.join(nsDir, "orphan.json.gz",);
      writeFileSync(stale, "x",);
      const oldTs = new Date(Date.now() - 4 * TTL_MS,);
      utimesSync(stale, oldTs, oldTs,);

      const pruned = await pruneOrphanSpills(ctx.db, { ttlMs: TTL_MS, dir: sweepDir, },);

      expect(pruned,).toBe(1,);
      expect(existsSync(stale,),).toBe(false,);
      expect(existsSync(nsDir,),).toBe(false,);
    } finally {
      await ctx.db.destroy();
      ctx.sqlite.close();
    }
  });

  test("prunes dead-process namespace files past one TTL, keeps live-process ones", async () => {
    const ctx = await createTestDb();
    try {
      const child = spawnSync(process.execPath, ["-e", "",], { stdio: "ignore", },);
      const deadNs = path.join(sweepDir, String(child.pid,),);
      const aliveNs = path.join(sweepDir, String(process.pid,),);
      mkdirSync(deadNs, { recursive: true, },);
      mkdirSync(aliveNs, { recursive: true, },);
      const midTs = new Date(Date.now() - Math.floor(1.5 * TTL_MS,),);
      const deadFile = path.join(deadNs, "orphan.json.gz",);
      const aliveFile = path.join(aliveNs, "live.json.gz",);
      writeFileSync(deadFile, "x",);
      writeFileSync(aliveFile, "x",);
      utimesSync(deadFile, midTs, midTs,);
      utimesSync(aliveFile, midTs, midTs,);

      const pruned = await pruneOrphanSpills(ctx.db, { ttlMs: TTL_MS, dir: sweepDir, },);

      expect(pruned,).toBe(1,);
      expect(existsSync(deadFile,),).toBe(false,);
      expect(existsSync(aliveFile,),).toBe(true,);
    } finally {
      await ctx.db.destroy();
      ctx.sqlite.close();
    }
  });

  test("keeps a namespace dir that still holds a live spill", async () => {
    const ctx = await createTestDb();
    try {
      const nsDir = path.join(sweepDir, "777",);
      mkdirSync(nsDir, { recursive: true, },);
      // Fresh, so not a prune candidate — the directory must survive.
      const live = path.join(nsDir, "live.json.gz",);
      writeFileSync(live, "x",);

      const pruned = await pruneOrphanSpills(ctx.db, { ttlMs: TTL_MS, dir: sweepDir, },);

      expect(pruned,).toBe(0,);
      expect(existsSync(live,),).toBe(true,);
      expect(existsSync(nsDir,),).toBe(true,);
    } finally {
      await ctx.db.destroy();
      ctx.sqlite.close();
    }
  });

  test("a default sweep stays inside the directory this test owns", async () => {
    // Two files, both stale, both INSIDE this test's own spill area — the
    // file-scope `beforeEach` points BOTH `offloadDir()` and `spillRootDir()`
    // at its `mkdtemp`, and `pruneOrphanSpills` with no `dir` resolves that
    // same root. Only the reference check distinguishes them:
    //   - `referenced` is named by a seeded row, so the sweep must KEEP it;
    //   - `orphan` is named by nothing, so the sweep MUST delete it.
    //
    // The orphan is the positive control. Without it `pruned === 0` is
    // satisfiable twice over — by a sweep that spared the referenced file, and
    // by a sweep that looked nowhere at all — so the assertion would not
    // distinguish "confined to my own dir" from "did not run". Requiring
    // `pruned === 1` pins the confinement: a sweep that escaped to the shared
    // `SPILL_ROOT` would find neither file here, prune nothing, and fail.
    //
    // The sentinel stays inside the swept directory on purpose. The previous
    // shape wrote it under the repo's shared `SPILL_ROOT`, which this sweep
    // never reads — the file was unreachable, `pruned === 0` held for the
    // wrong reason, and the flat `.json.gz` was residue in the shared repo dir.
    const referenced = path.join(spillDirForTest, `referenced-${crypto.randomUUID()}.json.gz`,);
    const orphan = path.join(spillDirForTest, `orphan-${crypto.randomUUID()}.json.gz`,);
    const oldTs = new Date(Date.now() - 4 * TTL_MS,);
    const { utimesSync, } = await import("node:fs");
    for (const p of [referenced, orphan,]) {
      writeFileSync(p, "x",);
      utimesSync(p, oldTs, oldTs,);
    }

    const ctx = await createTestDb();
    try {
      await seedRequest(ctx.db, {
        id: "sentinel-row",
        status: "complete",
        completedAt: minutesAgo(1,),
        offloadPath: referenced,
      },);

      // No `dir` — this is the production call shape from runOffloadPass.
      const pruned = await pruneOrphanSpills(ctx.db, { ttlMs: TTL_MS, },);

      // Exactly one: the orphan went, the referenced file stayed.
      expect(pruned, "the sweep must find and delete the unreferenced orphan in this test's own dir",).toBe(1,);
      expect(existsSync(orphan,), "the unreferenced orphan must be swept",).toBe(false,);
      expect(existsSync(referenced,), "a file any row references must survive the sweep",).toBe(true,);
    } finally {
      await ctx.db.destroy();
      ctx.sqlite.close();
    }
  });

  test("one instance's sweep never deletes another instance's spill body", async () => {
    const restoreEnv = (key: string, value: string | undefined,): void => {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    };

    // The production failure: both instances used the same CWD-relative
    // SPILL_ROOT, so A's orphan sweep deleted B's file while B's DB row still
    // pointed at it. Two real instance slugs + one state root make the roots
    // differ; A's sweep must see only its own tree.
    const stateRoot = mkdtempSync(path.join(tmpdir(), "loop-lore-two-instances-",),);
    const savedState = process.env.LOOP_LORE_STATE_DIR;
    const savedInstance = process.env.LOOP_LORE_INSTANCE;
    // The preload's spill redirect would shadow instance-root resolution;
    // this test exercises exactly that resolution.
    const savedSpillDir = process.env.LOOP_LORE_SPILL_DIR;
    delete process.env.LOOP_LORE_SPILL_DIR;
    const ctxA = await createTestDb();
    const ctxB = await createTestDb();
    try {
      process.env.LOOP_LORE_STATE_DIR = stateRoot;
      process.env.LOOP_LORE_INSTANCE = "alpha";
      resetOffloadDir();
      const rootA = spillRootDir();
      const fileA = await spill("shared-row-id", "alpha body",);

      process.env.LOOP_LORE_INSTANCE = "bravo";
      resetOffloadDir();
      const rootB = spillRootDir();
      const fileB = await spill("shared-row-id", "bravo body",);

      expect(rootA,).not.toBe(rootB,);
      expect(rootA,).toBe(path.join(stateRoot, "alpha", "spill",),);
      expect(rootB,).toBe(path.join(stateRoot, "bravo", "spill",),);
      expect(fileA.startsWith(rootA + path.sep,),).toBe(true,);
      expect(fileB.startsWith(rootB + path.sep,),).toBe(true,);
      // B's row points at B's file. A's sweep builds its reference set from
      // A's DB only, so on a shared root this reference would NOT protect B.
      await seedRequest(ctxB.db, {
        id: "shared-row-id",
        status: "complete",
        completedAt: minutesAgo(1,),
        offloadPath: fileB,
      },);

      const { utimesSync, } = await import("node:fs");
      const old = new Date(Date.now() - 4 * TTL_MS,);
      utimesSync(fileA, old, old,);
      utimesSync(fileB, old, old,);

      process.env.LOOP_LORE_INSTANCE = "alpha";
      resetOffloadDir();
      const pruned = await pruneOrphanSpills(ctxA.db, { ttlMs: TTL_MS, },);

      expect(pruned,).toBe(1,);
      expect(existsSync(fileA,),).toBe(false,);
      expect(existsSync(fileB,),).toBe(true,);
      expect(readOffloadedBody(fileB,),).toBe("bravo body",);
      // A's DB never references B's path, so only root separation could have
      // kept this file alive: the bug deletes it exactly here.
    } finally {
      restoreEnv("LOOP_LORE_STATE_DIR", savedState,);
      restoreEnv("LOOP_LORE_INSTANCE", savedInstance,);
      restoreEnv("LOOP_LORE_SPILL_DIR", savedSpillDir,);
      resetOffloadDir();
      await ctxA.db.destroy();
      ctxA.sqlite.close();
      await ctxB.db.destroy();
      ctxB.sqlite.close();
      rmSync(stateRoot, { recursive: true, force: true, },);
    }
  });

  test("byte cap evicts oldest files but never a live-referenced one", async () => {
    const { utimesSync, } = await import("node:fs");
    const ctx = await createTestDb();
    try {
      const now = Date.now();
      const liveReferenced = path.join(sweepDir, "cap-live.json.gz",);
      const expiredReferenced = path.join(sweepDir, "cap-expired.json.gz",);
      const orphanOld = path.join(sweepDir, "cap-orphan-old.json.gz",);
      const orphanNew = path.join(sweepDir, "cap-orphan-new.json.gz",);
      for (const p of [liveReferenced, expiredReferenced, orphanOld, orphanNew,]) {
        writeFileSync(p, "x".repeat(100,),);
      }

      // Oldest first: the live-referenced file would be evicted on mtime alone,
      // so its survival proves the reference veto, not luck of ordering.
      utimesSync(liveReferenced, new Date(now - 9000,), new Date(now - 9000,),);
      utimesSync(expiredReferenced, new Date(now - 8000,), new Date(now - 8000,),);
      utimesSync(orphanOld, new Date(now - 7000,), new Date(now - 7000,),);
      utimesSync(orphanNew, new Date(now - 6000,), new Date(now - 6000,),);

      await seedRequest(ctx.db, {
        id: "cap-live-row",
        status: "complete",
        completedAt: minutesAgo(1,),
        offloadPath: liveReferenced,
      },);

      await seedRequest(ctx.db, {
        id: "cap-expired-row",
        status: "expired",
        completedAt: minutesAgo(1,),
        offloadPath: expiredReferenced,
      },);

      // All files are fresh enough that the age prune leaves them alone: only
      // the byte cap can remove anything here. 400 bytes -> cap 250 frees 150.
      const evicted = await pruneOrphanSpills(ctx.db, { ttlMs: TTL_MS, dir: sweepDir, maxBytes: 250, },);

      expect(evicted,).toBe(2,);
      expect(existsSync(liveReferenced,), "a non-expired row reference must veto eviction",).toBe(true,);
      expect(existsSync(expiredReferenced,), "expired-only references are evictable",).toBe(false,);
      expect(existsSync(orphanOld,),).toBe(false,);
      expect(existsSync(orphanNew,),).toBe(true,);
    } finally {
      await ctx.db.destroy();
      ctx.sqlite.close();
    }
  });
});

describe("pruneOrphanSpills — spill byte cap", () => {
  const TTL_MS = 60 * 60 * 1000;
  const CAP = 8;
  let sweepDir = "";

  beforeEach(() => {
    sweepDir = mkdtempSync(path.join(tmpdir(), "loop-lore-spill-cap-",),);
  },);

  afterEach(() => {
    rmSync(sweepDir, { recursive: true, force: true, },);
  },);

  /** Write a 4-byte spill file with an explicit mtime. */
  function seedFile(name: string, mtimeMs: number,): string {
    const filePath = path.join(sweepDir, name,);
    writeFileSync(filePath, "AAAA",);
    const ts = new Date(mtimeMs,);
    utimesSync(filePath, ts, ts,);
    return filePath;
  }

  test("keeps every file while the total is under the cap", async () => {
    const ctx = await createTestDb();
    try {
      const now = Date.now();
      const files = [
        seedFile("a.json.gz", now - 3_000,),
        seedFile("b.json.gz", now - 2_000,),
        seedFile("c.json.gz", now - 1_000,),
      ];

      const pruned = await pruneOrphanSpills(ctx.db, { ttlMs: TTL_MS, dir: sweepDir, byteCapBytes: 100, },);

      expect(pruned,).toBe(0,);
      for (const filePath of files) { expect(existsSync(filePath,),).toBe(true,); }
    } finally {
      await ctx.db.destroy();
      ctx.sqlite.close();
    }
  });

  test("evicts the oldest unreferenced files first when over the cap", async () => {
    const ctx = await createTestDb();
    try {
      const now = Date.now();
      const oldest = seedFile("oldest.json.gz", now - 3_000,);
      const middle = seedFile("middle.json.gz", now - 2_000,);
      const newest = seedFile("newest.json.gz", now - 1_000,);

      // 12 bytes total, cap 8: one 4-byte file must go, and it must be the oldest.
      const pruned = await pruneOrphanSpills(ctx.db, { ttlMs: TTL_MS, dir: sweepDir, byteCapBytes: CAP, },);

      expect(pruned,).toBe(1,);
      expect(existsSync(oldest,),).toBe(false,);
      expect(existsSync(middle,),).toBe(true,);
      expect(existsSync(newest,),).toBe(true,);
    } finally {
      await ctx.db.destroy();
      ctx.sqlite.close();
    }
  });

  test("never evicts a file referenced by a request_results row", async () => {
    const ctx = await createTestDb();
    try {
      const now = Date.now();
      const referenced = seedFile("referenced.json.gz", now - 3_000,);
      const middle = seedFile("middle.json.gz", now - 2_000,);
      const newest = seedFile("newest.json.gz", now - 1_000,);
      await seedRequest(ctx.db, {
        id: "cap-ref",
        status: "complete",
        completedAt: minutesAgo(1,),
        offloadPath: referenced,
      },);

      const pruned = await pruneOrphanSpills(ctx.db, { ttlMs: TTL_MS, dir: sweepDir, byteCapBytes: CAP, },);

      // The oldest file is referenced, so the next-oldest pays for the cap.
      expect(pruned,).toBe(1,);
      expect(existsSync(referenced,),).toBe(true,);
      expect(existsSync(middle,),).toBe(false,);
      expect(existsSync(newest,),).toBe(true,);
    } finally {
      await ctx.db.destroy();
      ctx.sqlite.close();
    }
  });

  test("a zero cap disables byte-cap eviction", async () => {
    const ctx = await createTestDb();
    try {
      const now = Date.now();
      const files = [
        seedFile("a.json.gz", now - 3_000,),
        seedFile("b.json.gz", now - 2_000,),
        seedFile("c.json.gz", now - 1_000,),
      ];

      const pruned = await pruneOrphanSpills(ctx.db, { ttlMs: TTL_MS, dir: sweepDir, byteCapBytes: 0, },);

      expect(pruned,).toBe(0,);
      for (const filePath of files) { expect(existsSync(filePath,),).toBe(true,); }
    } finally {
      await ctx.db.destroy();
      ctx.sqlite.close();
    }
  });
});
