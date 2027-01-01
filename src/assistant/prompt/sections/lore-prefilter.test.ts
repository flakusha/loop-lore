// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Contract tests for the FTS5 lore prefilter (AC3 of
 * TASK-harness-assistant-personalities): the prefilter may narrow candidates
 * but must never change which entries the activation gate injects.
 */
import { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Kysely, sql, } from "kysely";
import { createSqliteDialect, } from "../../../db";
import { up as upLoreFts, } from "../../../db/migrations/049_lore_fts";
import type { DB, } from "../../../db/schema";
import { type ActivationEntry, matchSelectiveKeys, } from "./lore-activation";
import {
  buildLoreFtsQuery,
  isFtsFilterable,
  type PrefilterEntry,
  prefilterLoreEntries,
} from "./lore-prefilter";

/** One fixture entry: activation fields plus the two indexed key columns. */
interface FixtureEntry extends PrefilterEntry {
  key_type: string | null;
}

function entry(overrides: Partial<FixtureEntry> & { id: string },): FixtureEntry {
  return {
    keys: null,
    key_groups: null,
    key_type: null,
    selective: 1,
    constant: 0,
    ...overrides,
  };
}

const ENTRIES: FixtureEntry[] = [
  entry({ id: "plain-hit", keys: '["dragon"]', },),
  entry({ id: "plain-miss", keys: '["unicorn"]', },),
  entry({ id: "group-hit", keys: '["sword","shield"]', key_groups: '[["sword","shield"]]', },),
  entry({ id: "regex-hit", keys: '["dr.*gon"]', key_type: "regex", },),
  entry({ id: "no-keys", keys: "[]", },),
  entry({ id: "constant", keys: "[]", selective: 0, constant: 1, },),
  entry({ id: "punct", keys: '["dragon\'s lair"]', },),
];

/** Lowercased word set, exactly as the lore section derives it. */
function words(window: string,): Set<string> {
  const out = new Set<string>();
  for (const w of window.toLowerCase().split(/[^a-z0-9]+/i,)) {
    if (w) { out.add(w,); }
  }

  return out;
}

/** The activation gate's verdict for one entry (key-dependent part only). */
function injects(e: FixtureEntry, window: string,): boolean {
  if (e.constant || !e.selective) { return true; }
  const activation = { ...e, scan_depth: null, activation_chance: null, } as ActivationEntry;
  return matchSelectiveKeys(activation, words(window,), window,).active;
}

/** Entries the prefilter admits, then the gate injects. */
async function prefilteredInjected(db: Kysely<DB>, window: string,): Promise<string[]> {
  const candidates = await prefilterLoreEntries(db, ENTRIES, words(window,),);
  return ENTRIES.filter((e,) => candidates.has(e.id,) && injects(e, window,)).map((e,) => e.id).sort();
}

/** Entries the full scan injects (no prefilter). */
function fullScanInjected(window: string,): string[] {
  return ENTRIES.filter((e,) => injects(e, window,)).map((e,) => e.id).sort();
}

describe("lore prefilter", () => {
  let sqlite: Database;
  let db: Kysely<DB>;

  beforeAll(async () => {
    sqlite = new Database(":memory:",);
    db = new Kysely<DB>({ dialect: createSqliteDialect(sqlite,), },);
    // Minimal source schema: exactly the columns migration 049 indexes.
    await sql`CREATE TABLE actor_lore_entries (id text primary key, keys text, key_groups text)`.execute(db,);
    await sql`CREATE TABLE world_lore_entries (id text primary key, keys text, key_groups text)`.execute(db,);
    await upLoreFts(db as unknown as Kysely<unknown>,);
    for (const e of ENTRIES) {
      await sql`INSERT INTO actor_lore_entries (id, keys, key_groups) VALUES (${e.id}, ${e.keys}, ${e.key_groups})`
        .execute(db,);
    }
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("prefilter + gate equals full scan + gate", async () => {
    for (const window of ["The dragon raised its sword and shield.", "zebra crossing", "drzzzgon appeared",]) {
      expect(await prefilteredInjected(db, window,),).toEqual(fullScanInjected(window,),);
    }
  });

  test("never drops an entry the gate injects", async () => {
    const window = "The dragon raised its sword and shield.";
    const candidates = await prefilterLoreEntries(db, ENTRIES, words(window,),);
    for (const e of ENTRIES) {
      if (injects(e, window,)) { expect(candidates.has(e.id,),).toBe(true,); }
    }

    // The regex entry matches text FTS cannot see; it is exempt, not dropped.
    expect(candidates.has("regex-hit",),).toBe(true,);
  });

  test("no FTS match still admits every exempt entry", async () => {
    const candidates = await prefilterLoreEntries(db, ENTRIES, words("zebra crossing",),);
    expect([...candidates,].sort(),).toEqual(["constant", "no-keys", "regex-hit",],);
  });

  test("empty word set admits everything", async () => {
    const candidates = await prefilterLoreEntries(db, ENTRIES, [],);
    expect(candidates.size,).toBe(ENTRIES.length,);
  });

  test("missing index falls back to the full scan and reports bypass", async () => {
    const bare = new Database(":memory:",);
    const bareDb = new Kysely<DB>({ dialect: createSqliteDialect(bare,), },);
    try {
      let bypass = 0;
      const candidates = await prefilterLoreEntries(bareDb, ENTRIES, words("dragon",), {
        onBypass: (count,) => {
          bypass += count;
        },
      },);

      expect(candidates.size,).toBe(ENTRIES.length,);
      expect(bypass,).toBe(ENTRIES.length - 3,);
    } finally {
      await bareDb.destroy();
    }
  });

  test("mode off admits all rows under the cap and reports bypass", async () => {
    let bypass = 0;
    const candidates = await prefilterLoreEntries(db, ENTRIES, words("zebra crossing",), {
      mode: "off",
      onBypass: (count,) => {
        bypass += count;
      },
    },);

    expect(candidates.size,).toBe(ENTRIES.length,);
    expect(bypass,).toBe(ENTRIES.length - 3,);
  });

  test("auto mode does not report bypass when FTS narrows", async () => {
    let bypass = 0;
    const candidates = await prefilterLoreEntries(db, ENTRIES, words("dragon",), {
      mode: "auto",
      onBypass: (count,) => {
        bypass += count;
      },
    },);

    expect(candidates.has("plain-miss",),).toBe(false,);
    expect(bypass,).toBe(0,);
  });

  test("triggers keep the index in step with both source tables", async () => {
    const keysOf = (id: string,) =>
      sql<{ keys: string }>`SELECT keys FROM lore_fts WHERE entry_id = ${id}`.execute(db,);

    await sql`INSERT INTO world_lore_entries (id, keys, key_groups) VALUES ('w1', '["tiger"]', null)`.execute(db,);
    expect((await keysOf("w1",)).rows,).toEqual([{ keys: '["tiger"] ', },],);

    await sql`UPDATE actor_lore_entries SET keys = '["wyvern"]' WHERE id = 'plain-hit'`.execute(db,);
    expect((await keysOf("plain-hit",)).rows,).toEqual([{ keys: '["wyvern"] ', },],);

    await sql`DELETE FROM world_lore_entries WHERE id = 'w1'`.execute(db,);
    expect((await keysOf("w1",)).rows,).toEqual([],);
  });
});

describe("isFtsFilterable", () => {
  test("exempts the paths FTS cannot decide", () => {
    expect(isFtsFilterable(entry({ id: "a", keys: '["dragon"]', },),),).toBe(true,);
    expect(isFtsFilterable(entry({ id: "b", keys: '["dragon"]', key_type: "regex", },),),).toBe(false,);
    expect(isFtsFilterable(entry({ id: "c", keys: "[]", },),),).toBe(false,);
    expect(isFtsFilterable(entry({ id: "d", keys: '["dragon"]', constant: 1, },),),).toBe(false,);
    expect(isFtsFilterable(entry({ id: "e", keys: '["dragon"]', selective: 0, },),),).toBe(false,);
    expect(isFtsFilterable(entry({ id: "f", keys: null, key_groups: '[["a"]]', },),),).toBe(true,);
  });
});

describe("buildLoreFtsQuery", () => {
  test("quotes every term so FTS operators stay inert", () => {
    expect(buildLoreFtsQuery(["or", "ne*ar",],),).toBe('"or" OR "ne*ar"',);
    expect(buildLoreFtsQuery(['say "hi"',],),).toBe('"say ""hi"""',);
  });

  test("returns null when there is nothing to match", () => {
    expect(buildLoreFtsQuery([],),).toBeNull();
    expect(buildLoreFtsQuery(["",],),).toBeNull();
  });
});
