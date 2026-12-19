// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, test, } from "bun:test";
import { Kysely, } from "kysely";
import { asTableName, } from "../hash/record-hash";
import {
  __peekContentVersionRegistry,
  __resetContentVersionRegistry,
  computeRowHash,
  getContentEnvelope,
  registerContentVersion,
  runBatchRefresh,
} from "./content-version";
import { createSqliteDialect, } from "./index";

afterEach(() => {
  __resetContentVersionRegistry();
},);

describe("registerContentVersion", () => {
  test("stores the projection keyed on (table, v)", () => {
    registerContentVersion("messages", 1, ["chat_id", "author_id", "body",],);
    const r = __peekContentVersionRegistry();
    expect(r.get("messages",)?.get(1,),).toEqual(["author_id", "body", "chat_id",],);
  });

  test("is idempotent on duplicate registration", () => {
    registerContentVersion("messages", 1, ["chat_id", "body",],);
    registerContentVersion("messages", 1, ["body", "chat_id",],);
    const r = __peekContentVersionRegistry();
    expect(r.get("messages",)?.size,).toBe(1,);
  });

  test("normalizes column casing + ordering", () => {
    registerContentVersion("messages", 2, ["CHAT_ID", "Body",],);
    const cols = __peekContentVersionRegistry().get("messages",)?.get(2,);
    expect(cols,).toEqual(["body", "chat_id",],);
  });

  test("throws on duplicate v with different columns", () => {
    registerContentVersion("messages", 1, ["a", "b",],);
    expect(() => registerContentVersion("messages", 1, ["a", "c",],)).toThrow(/different columns/,);
  });

  test("throws on empty projection", () => {
    expect(() => registerContentVersion("messages", 1, [],)).toThrow(/empty/,);
  });

  test("content_version 0 is a valid base (pre-ship); negative/fractional invalid", () => {
    registerContentVersion("messages", 0, ["a",],);
    expect(__peekContentVersionRegistry().get("messages",)?.get(0,),).toEqual(["a",],);
    expect(() => registerContentVersion("messages", -1, ["a",],)).toThrow(/invalid/,);
    expect(() => registerContentVersion("messages", 1.5, ["a",],)).toThrow(/invalid/,);
  });
});

describe("getContentEnvelope", () => {
  test("emits the v projection", () => {
    registerContentVersion("messages", 1, ["chat_id", "body",],);
    const env = getContentEnvelope(asTableName("messages",), {
      id: "m1",
      content_version: 1,
      chat_id: "c1",
      body: "hi",
      metadata: "extra", // ignored (not in projection)
    },);

    expect(env,).toEqual({ chat_id: "c1", body: "hi", },);
  });

  test("returns null for unknown table", () => {
    expect(getContentEnvelope(asTableName("messages",), { id: "x", content_version: 1, },),).toBeNull();
  });

  test("returns null for unknown content_version", () => {
    registerContentVersion("messages", 1, ["chat_id",],);
    expect(getContentEnvelope(asTableName("messages",), { id: "x", content_version: 99, chat_id: "c", },),).toBeNull();
  });

  test("skips undefined values", () => {
    registerContentVersion("messages", 1, ["chat_id", "body",],);
    const env = getContentEnvelope(asTableName("messages",), {
      id: "x",
      content_version: 1,
      chat_id: "c",
      // body is undefined
      body: undefined,
    },);

    expect(env,).toEqual({ chat_id: "c", },);
  });
});

describe("computeRowHash", () => {
  test("produces same hash for same input", () => {
    registerContentVersion("messages", 1, ["chat_id", "body",],);
    const row = { id: "m1", content_version: 1, chat_id: "c1", body: "hi", };
    expect(computeRowHash(asTableName("messages",), row,),).toBe(
      computeRowHash(asTableName("messages",), row,),
    );
  });

  test("different row content → different hash", () => {
    registerContentVersion("messages", 1, ["chat_id", "body",],);
    const a = computeRowHash(asTableName("messages",), { id: "m1", content_version: 1, chat_id: "c1", body: "hi", },);
    const b = computeRowHash(asTableName("messages",), { id: "m1", content_version: 1, chat_id: "c1", body: "ho", },);
    expect(a,).not.toBe(b,);
  });

  test("returns null when projection missing", () => {
    const h = computeRowHash(asTableName("messages",), { id: "x", content_version: 1, },);
    expect(h,).toBeNull();
  });

  test("bumping content_version changes the hash projection path", () => {
    registerContentVersion("messages", 1, ["chat_id",],);
    registerContentVersion("messages", 2, ["chat_id", "body",],);
    const v1 = computeRowHash(asTableName("messages",), { id: "m1", content_version: 1, chat_id: "c1", },);
    const v2 = computeRowHash(asTableName("messages",), { id: "m1", content_version: 2, chat_id: "c1", body: "x", },);
    expect(v1,).not.toBe(v2,);
  });
});

describe("runBatchRefresh", () => {
  let sqlite: Database;
  let db: Kysely<any>;

  const TABLE = "cv_refresh_rows";

  beforeAll(() => {
    sqlite = new Database(":memory:",);
    db = new Kysely({ dialect: createSqliteDialect(sqlite,), },);
    sqlite.run(
      `CREATE TABLE ${TABLE} (id TEXT PRIMARY KEY, content_version INTEGER NOT NULL, body TEXT NOT NULL, record_hash TEXT NOT NULL DEFAULT '')`,
    );
  },);

  afterAll(async () => {
    await db.destroy();
    sqlite.close();
  },);

  afterEach(() => {
    __resetContentVersionRegistry();
    sqlite.run(`DELETE FROM ${TABLE}`,);
  },);

  function insertRow(id: string, contentVersion: number, body: string, recordHash: string,): void {
    sqlite.run(
      `INSERT INTO ${TABLE} (id, content_version, body, record_hash) VALUES (?, ?, ?, ?)`,
      [id, contentVersion, body, recordHash,],
    );
  }

  function dbWithConcurrentWriter(onUpdate: () => void,): typeof db {
    return {
      selectFrom: (table: string,) => db.selectFrom(table,),
      updateTable: (table: string,) => {
        // Kysely builders are immutable: every chained call returns a new
        // instance, so the proxy must follow `current` rather than pin the
        // first builder.
        let current = db.updateTable(table,);
        let proxy: typeof current;
        const handler: ProxyHandler<typeof current> = {
          get(_target, prop,) {
            if (prop === "executeTakeFirst" || prop === "execute") {
              return async (...args: unknown[]) => {
                onUpdate();
                const run = Reflect.get(current, prop,) as (...a: unknown[]) => Promise<unknown>;
                return await run.apply(current, args,);
              };
            }

            const value = Reflect.get(current, prop,) as unknown;
            if (typeof value !== "function") { return value; }
            return (...args: unknown[]) => {
              current = (value as (...a: unknown[]) => typeof current).apply(current, args,);
              return proxy;
            };
          },
        };

        proxy = new Proxy({} as typeof current, handler,);
        return proxy;
      },
    } as unknown as typeof db;
  }

  test("returns zeros when the table has no registered projection", async () => {
    expect(await runBatchRefresh(db, TABLE,),).toEqual({ scanned: 0, updated: 0, skipped: 0, },);
  });

  test("rehashes stale rows once, then is a no-op; skips unknown versions", async () => {
    registerContentVersion(TABLE, 0, ["body",],);
    insertRow("r1", 0, "alpha", "stale",);
    insertRow("r2", 0, "beta", "stale",);
    // content_version 1 has no registered projection → must be skipped, not hashed.
    insertRow("r3", 1, "gamma", "",);

    const first = await runBatchRefresh(db, TABLE,);
    expect(first,).toEqual({ scanned: 3, updated: 2, skipped: 1, },);

    // Second pass: hashes now match → nothing updated.
    const second = await runBatchRefresh(db, TABLE,);
    expect(second,).toEqual({ scanned: 3, updated: 0, skipped: 1, },);

    // r3 (unknown projection) must never be written.
    const r3 = sqlite.query(`SELECT record_hash FROM ${TABLE} WHERE id = 'r3'`,).get() as { record_hash: string };
    expect(r3.record_hash,).toBe("",);

    const refreshed = sqlite.query(`SELECT id, record_hash FROM ${TABLE} ORDER BY id`,).all() as {
      id: string;
      record_hash: string;
    }[];

    const byId = new Map(refreshed.map((row,) => [row.id, row.record_hash,]),);

    expect(byId.get("r1",) ?? "",).toBe(
      computeRowHash(asTableName(TABLE,), {
        id: "r1",
        content_version: 0,
        body: "alpha",
      },) ?? "",
    );

    expect(byId.get("r2",) ?? "",).toBe(
      computeRowHash(asTableName(TABLE,), {
        id: "r2",
        content_version: 0,
        body: "beta",
      },) ?? "",
    );

    expect(byId.get("r1",),).not.toBe("stale",);
    expect(byId.get("r2",),).not.toBe("stale",);
  });

  test("contentVersion filter only refreshes rows at that version", async () => {
    registerContentVersion(TABLE, 0, ["body",],);
    insertRow("f1", 0, "delta", "stale",);
    insertRow("f2", 3, "omega", "stale",);

    const result = await runBatchRefresh(db, TABLE, { contentVersion: 0, },);
    expect(result,).toEqual({ scanned: 1, updated: 1, skipped: 0, },);
    const f2 = sqlite.query(`SELECT record_hash FROM ${TABLE} WHERE id = 'f2'`,).get() as { record_hash: string };
    expect(f2.record_hash,).toBe("stale",);
  });

  test("keyset pagination visits every row exactly once when the set grows mid-scan", async () => {
    registerContentVersion(TABLE, 0, ["body",],);
    insertRow("r1", 0, "alpha", "stale",);
    insertRow("r2", 0, "beta", "stale",);
    insertRow("r3", 0, "gamma", "stale",);
    insertRow("r4", 0, "delta", "stale",);

    // A row inserted before the cursor shifts every OFFSET-based page, so the
    // second page would re-read r2 and never reach r4.
    let inserted = false;
    const mutating = dbWithConcurrentWriter(() => {
      if (inserted) { return; }
      inserted = true;
      insertRow("r0", 0, "zero", "stale",);
    },);

    const result = await runBatchRefresh(mutating, TABLE, { batchSize: 2, },);
    expect(result,).toEqual({ scanned: 4, updated: 4, skipped: 0, },);

    for (const id of ["r1", "r2", "r3", "r4",]) {
      const row = sqlite.query(`SELECT record_hash FROM ${TABLE} WHERE id = ?`,).get(id,) as { record_hash: string };
      expect(row.record_hash,).toBe(
        computeRowHash(asTableName(TABLE,), {
          id,
          content_version: 0,
          body: id === "r1" ? "alpha" : id === "r2" ? "beta" : id === "r3" ? "gamma" : "delta",
        },) ?? "",
      );
    }
  });

  test("leaves a concurrent writer's record_hash untouched", async () => {
    registerContentVersion(TABLE, 0, ["body",],);
    insertRow("r1", 0, "alpha", "stale",);
    const racing = dbWithConcurrentWriter(() => {
      sqlite.run(`UPDATE ${TABLE} SET record_hash = 'fresh-writer' WHERE id = 'r1'`,);
    },);

    const result = await runBatchRefresh(racing, TABLE,);
    expect(result,).toEqual({ scanned: 1, updated: 0, skipped: 0, },);

    const r1 = sqlite.query(`SELECT record_hash FROM ${TABLE} WHERE id = 'r1'`,).get() as { record_hash: string };
    expect(r1.record_hash,).toBe("fresh-writer",);
  });
});
