// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the lore access profile value object (TASK-
 * lore-access-profile-schema-and-migration): the migration 022 column on
 * `actors` (up adds it, down removes it, pre-existing rows stay readable with
 * the empty default) and the parse/serialize/fetch/save helpers the
 * intersection-logic and access-tags follow-ups consume.
 */
import { Database, } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import { Kysely, } from "kysely";
import { ActorType, } from "../../db/enums";
import { createSqliteDialect, } from "../../db/index";
import { getMigrationFiles, } from "../../db/migrate";
import type { DB, } from "../../db/schema";
import {
  createTestDb,
  destroyTestDb,
  type TestDb,
} from "../../test-utils/create-test-db";
import { insertActors, insertUsers, } from "../../test-utils/insert-helpers";
import {
  EMPTY_LORE_ACCESS_PROFILE,
  fetchLoreAccessProfile,
  LORE_ACCESS_FACETS,
  type LoreAccessProfile,
  normalizeLoreAccessTags,
  parseLoreAccessProfile,
  saveLoreAccessProfile,
  serializeLoreAccessProfile,
} from "./access-profile";

describe("migration 022_lore_access_profile", () => {
  test("actors carry a nullable lore_access column after the full chain", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const columns = sqlite
        .query("SELECT * FROM pragma_table_info('actors')",)
        .all() as { name: string; type: string; dflt_value: string | null; notnull: number }[];

      const column = columns.find((c,) => c.name === "lore_access");
      expect(column,).toBeDefined();
      expect(column!.type.toLowerCase(),).toBe("text",);
      expect(column!.notnull,).toBe(0,);
      expect(column!.dflt_value,).toBeNull();
      expect(db,).toBeDefined();
    } finally {
      await destroyTestDb({ db, sqlite, },);
    }
  });

  test("down drops the column again", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const migrations = await getMigrationFiles();
      const migration = migrations["022_lore_access_profile"]!;
      if (!migration.down) { throw new Error("022 must have down()",); }
      await migration.down(db,);
      const names = (sqlite
        .query("SELECT name FROM pragma_table_info('actors')",)
        .all() as { name: string }[]).map((r,) => r.name);

      expect(names,).not.toContain("lore_access",);
    } finally {
      await destroyTestDb({ db, sqlite, },);
    }
  });

  test("roundtrip up → down → up restores the column", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const migrations = await getMigrationFiles();
      const migration = migrations["022_lore_access_profile"]!;
      if (!migration.down) { throw new Error("022 must have down()",); }
      await migration.down(db,);
      await migration.up(db,);
      const names = (sqlite
        .query("SELECT name FROM pragma_table_info('actors')",)
        .all() as { name: string }[]).map((r,) => r.name);

      expect(names,).toContain("lore_access",);
    } finally {
      await destroyTestDb({ db, sqlite, },);
    }
  });
});

describe("lore access profile storage", () => {
  let db: Kysely<DB>;
  let fixture: TestDb;
  let ownerId: string;
  let actorId: string;

  beforeAll(async () => {
    fixture = await createTestDb();
    db = fixture.db;
  },);

  afterAll(async () => {
    await destroyTestDb(fixture,);
  },);

  beforeEach(async () => {
    await db.deleteFrom("actors",).execute();
    await db.deleteFrom("users",).execute();
    ownerId = crypto.randomUUID();
    await insertUsers(db, "owner", "Owner", { id: ownerId, },);
    actorId = await insertActors(db, "Iria", {
      actor_type: ActorType.Character,
      owner_id: ownerId,
      agent_type: "ai",
    },);
  },);

  test("a pre-migration-shaped row (NULL column) reads as the empty profile", async () => {
    const profile = await fetchLoreAccessProfile(db, actorId,);
    expect(profile,).toEqual(EMPTY_LORE_ACCESS_PROFILE,);
  });

  test("an unknown actor reads as the empty profile", async () => {
    const profile = await fetchLoreAccessProfile(db, "no-such-actor",);
    expect(profile,).toEqual(EMPTY_LORE_ACCESS_PROFILE,);
  });

  test("save then fetch round-trips the profile", async () => {
    const profile: LoreAccessProfile = {
      history: ["Dragon Attack", "dragon-attack",],
      skills: ["Herb-Lore",],
      knowledge: ["house-amaryllis",],
      communication: ["Temple Priest",],
    };

    await saveLoreAccessProfile(db, actorId, profile,);
    const stored = await fetchLoreAccessProfile(db, actorId,);
    expect(stored,).toEqual({
      communication: ["temple priest",],
      history: ["dragon attack", "dragon-attack",],
      knowledge: ["house-amaryllis",],
      skills: ["herb-lore",],
    },);

    const raw = await db
      .selectFrom("actors",)
      .select("lore_access",)
      .where("id", "=", actorId,)
      .executeTakeFirstOrThrow();

    expect(raw.lore_access,).toBe(
      '{"history":["dragon attack","dragon-attack"],"skills":["herb-lore"],"knowledge":["house-amaryllis"],"communication":["temple priest"]}',
    );
  });

  test("saving for a missing actor throws", async () => {
    expect(saveLoreAccessProfile(db, "no-such-actor", EMPTY_LORE_ACCESS_PROFILE,),)
      .rejects.toThrow("actor not found: no-such-actor",);
  });

  test("every facet round-trips through the typed column", async () => {
    const profile: LoreAccessProfile = {
      history: ["h1",],
      skills: ["s1",],
      knowledge: ["k1",],
      communication: ["c1",],
    };

    await saveLoreAccessProfile(db, actorId, profile,);
    for (const facet of LORE_ACCESS_FACETS) {
      const read = await fetchLoreAccessProfile(db, actorId,);
      expect(read[facet],).toEqual(profile[facet],);
    }
  });
});

describe("lore access profile value object", () => {
  test("normalizeLoreAccessTags trims, folds, drops empties and dedupes", () => {
    expect(normalizeLoreAccessTags(
      ["  Herb-Lore ", "", "herb-lore", 42, "ancient-language",],
    ),).toEqual(["ancient-language", "herb-lore",],);
  });

  test("parseLoreAccessProfile falls back to empty on null, junk and wrong shapes", () => {
    expect(parseLoreAccessProfile(null,),).toEqual(EMPTY_LORE_ACCESS_PROFILE,);
    expect(parseLoreAccessProfile(undefined,),).toEqual(EMPTY_LORE_ACCESS_PROFILE,);
    expect(parseLoreAccessProfile("",),).toEqual(EMPTY_LORE_ACCESS_PROFILE,);
    expect(parseLoreAccessProfile("not-json",),).toEqual(EMPTY_LORE_ACCESS_PROFILE,);
    expect(parseLoreAccessProfile('{"skills":"not-an-array"}',),)
      .toEqual(EMPTY_LORE_ACCESS_PROFILE,);

    expect(parseLoreAccessProfile('["just","an","array"]',),)
      .toEqual(EMPTY_LORE_ACCESS_PROFILE,);
  });

  test("parseLoreAccessProfile reads known facets and ignores unknown keys", () => {
    const parsed = parseLoreAccessProfile(
      '{"history":["h2","h1"],"skills":[],"knowledge":["k1"],"communication":[],"bogus":["x"]}',
    );

    expect(parsed,).toEqual({
      history: ["h1", "h2",],
      skills: [],
      knowledge: ["k1",],
      communication: [],
    },);
  });

  test("serializeLoreAccessProfile emits canonical compact JSON", () => {
    expect(serializeLoreAccessProfile({
      communication: ["B",],
      skills: [],
      history: ["A", "a",],
      knowledge: [],
    },),).toBe(
      '{"history":["a"],"skills":[],"knowledge":[],"communication":["b"]}',
    );
  });

  test("serialize then parse is the identity", () => {
    const profile: LoreAccessProfile = {
      history: ["dragon-attack",],
      skills: ["herb-lore",],
      knowledge: [],
      communication: ["temple-priest",],
    };

    expect(parseLoreAccessProfile(serializeLoreAccessProfile(profile,),),)
      .toEqual(profile,);
  });
});

/** Guard: the migration chain still covers 022 for a fresh raw handle. */
describe("migration chain picks up 022", () => {
  test("a baseline-updated DB parses stored profiles", async () => {
    const sqlite = new Database(":memory:",);
    const raw = new Kysely<DB>({ dialect: createSqliteDialect(sqlite,), },);
    try {
      const migrations = await getMigrationFiles();
      for (const name of Object.keys(migrations,).sort()) {
        await migrations[name]!.up(raw,);
      }

      await insertUsers(raw, "u1", "U1", { id: "u1", },);
      await insertActors(raw, "A1", {
        id: "a1",
        actor_type: ActorType.Character,
        owner_id: "u1",
        agent_type: "ai",
      },);

      await raw.updateTable("actors",)
        .set("lore_access", '{"skills":["herb-lore"]}',)
        .where("id", "=", "a1",)
        .execute();

      const row = await raw.selectFrom("actors",)
        .select("lore_access",)
        .where("id", "=", "a1",)
        .executeTakeFirstOrThrow();

      expect(parseLoreAccessProfile(row.lore_access,).skills,).toEqual(["herb-lore",],);
    } finally {
      await raw.destroy();
    }
  });
});
