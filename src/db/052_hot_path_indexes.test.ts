// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Final-schema behavior for the 052 hot-path indexes.
 *
 * Each index exists for one per-turn read path; the planner only drops a sort
 * when the indexed column order (and DESC direction) matches the query. The
 * audit index is an expression index over a partial set, so it is only used
 * when the query repeats `json_extract(details, '$.chatId')` verbatim.
 */
import { Database, } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Kysely, sql, } from "kysely";

import { createSqliteDialect, } from "./index";
import { getMigrationFiles, } from "./migrate";

/** Apply the whole migration chain to this test's isolated in-memory DB. */
async function applyMigrations(database: Kysely<unknown>,): Promise<void> {
  for (const migration of Object.values(await getMigrationFiles(),)) {
    await migration.up(database,);
  }
}

interface IndexColumn {
  name: string | null;
  desc: number;
  key: number;
}

describe("052 hot-path indexes (final schema)", () => {
  let raw: Database;
  let db: Kysely<unknown>;

  beforeEach(async () => {
    raw = new Database(":memory:",);
    db = new Kysely({ dialect: createSqliteDialect(raw,), },);
    await applyMigrations(db,);
  },);

  afterEach(async () => {
    await db.destroy();
    raw.close();
  },);

  function indexColumns(index: string,): IndexColumn[] {
    return raw
      .query(`SELECT name, "desc", key FROM pragma_index_xinfo(?) WHERE key = 1`,)
      .all(index,) as IndexColumn[];
  }

  test("messages indexes lead with chat_id then the filter column", () => {
    expect(indexColumns("idx_messages_chat_actor",).map((c,) => c.name),).toEqual([
      "chat_id",
      "actor_id",
    ],);

    expect(indexColumns("idx_messages_chat_content_type",).map((c,) => c.name),).toEqual([
      "chat_id",
      "content_type",
    ],);
  });

  test("actor_memories indexes keep their DESC ordering", () => {
    const importance = indexColumns("idx_actor_memories_actor_importance",);
    expect(importance.map((c,) => [c.name, c.desc,]),).toEqual([
      ["actor_id", 0,],
      ["importance", 1,],
    ],);

    const recall = indexColumns("idx_actor_memories_actor_source_chat_created",);
    expect(recall.map((c,) => [c.name, c.desc,]),).toEqual([
      ["actor_id", 0,],
      ["source_chat_id", 0,],
      ["created_at", 1,],
    ],);
  });

  test("injection history uses the partial expression index", async () => {
    const list = raw
      .query(`SELECT partial FROM pragma_index_list('memory_audit_log') WHERE name = ?`,)
      .get("idx_memory_audit_log_inject_chat",) as { partial: number };

    expect(list.partial,).toBe(1,);
    // The leading key is an expression (no column name), not a plain column.
    expect(indexColumns("idx_memory_audit_log_inject_chat",)[0]?.name,).toBeNull();

    await sql`INSERT INTO memory_audit_log (id, memory_id, actor_id, action, details, created_at)
      VALUES ('a1', 'm1', 'actor-1', 'inject', '{"chatId":"chat-1"}', '2026-01-01T00:00:00.000Z')`.execute(db,);

    const plan = raw
      .query(
        `EXPLAIN QUERY PLAN
         SELECT memory_id, details FROM memory_audit_log
         WHERE action = 'inject'
           AND json_valid(details) AND json_extract(details, '$.chatId') = 'chat-1'
         ORDER BY created_at DESC LIMIT 200`,
      )
      .all() as { detail: string }[];

    const details = plan.map((row,) => row.detail).join("\n",);
    expect(details,).toContain("idx_memory_audit_log_inject_chat",);
    expect(details,).not.toContain("TEMP B-TREE",);
  });
});
