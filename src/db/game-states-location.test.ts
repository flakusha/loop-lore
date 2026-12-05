// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/** Contract test for 031_game_states_location_id. */
import { Database, } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Kysely, } from "kysely";
import { createSqliteDialect, } from "./index";
import { down, up, } from "./migrations/031_game_states_location_id";
interface ColumnInfo {
  name: string;
  notnull: number;
}
describe("031_game_states_location_id", () => {
  let raw: Database;
  let db: Kysely<unknown>;
  beforeEach(() => {
    raw = new Database(":memory:",);
    db = new Kysely<unknown>({ dialect: createSqliteDialect(raw,), },);
    raw.run("CREATE TABLE game_states (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL)",);
  },);

  afterEach(async () => {
    await db.destroy();
    raw.close();
  },);

  test("up adds a nullable location_id column and a chat/location index", async () => {
    await up(db,);
    const cols = raw.query("PRAGMA table_info(game_states)",).all() as ColumnInfo[];
    const location = cols.find((c,) => c.name === "location_id");
    expect(location,).toBeDefined();
    expect(location!.notnull,).toBe(0,);
    const names = (raw.query("SELECT name FROM sqlite_master WHERE type = ?",).all("index",) as { name: string }[]).map(
      (r,) => r.name,
    );

    expect(names,).toContain("idx_game_states_chat_location",);
  });

  test("up then down round-trips", async () => {
    await up(db,);
    await down(db,);
    const names = (raw.query("SELECT name FROM sqlite_master WHERE type = ?",).all("index",) as { name: string }[]).map(
      (r,) => r.name,
    );

    expect(names,).not.toContain("idx_game_states_chat_location",);
  });
});
