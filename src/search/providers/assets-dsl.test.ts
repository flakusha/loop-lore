// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Asset DSL pushdown coverage: every compiled condition kind executed against
 * a real SQLite fixture, the compile switch's resolved/unresolved branches,
 * and the provider browse/exact paths that consume the filter.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { AssetLinkEntity, AssetType, AssetVisibility, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertAssetLinks,
  insertAssets,
  insertAssetTags,
  insertCharacters,
  insertChats,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { type DslClause, parseDsl, } from "../dsl";
import {
  type AssetDslCondition,
  buildAssetDslPredicates,
  compileAssetClauses,
  createAssetProviders,
} from "./assets";

let db: Kysely<DB>;
let sqlite: Database;
let ownerId: string;
let strangerId: string;
let heroId: string;
let allyId: string;
let archivedId: string;
let actorId: string;
let chatId: string;
let characterId: string;
let worldId: string;
let untaggedId: string;

beforeAll(async () => {
  ({ db, sqlite, } = await createTestDb());
  ownerId = uid();
  strangerId = uid();
  await insertUsers(db, "asset-dsl-owner", "Owner", { id: ownerId, } as never,);
  await insertUsers(db, "asset-dsl-stranger", "Stranger", { id: strangerId, } as never,);

  actorId = uid();
  await insertActors(db, "Barkeep", {
    id: actorId,
    owner_id: ownerId,
    actor_type: "character",
    visibility: "public",
  } as never,);

  chatId = uid();
  await insertChats(db, "Tavern Tales", ownerId, { id: chatId, } as never,);
  characterId = uid();
  await insertCharacters(db, ownerId, "Barkeep Sheet", { id: characterId, } as never,);
  worldId = uid();
  await insertWorlds(db, ownerId, "Tavern World", { id: worldId, } as never,);

  heroId = await insertAssets(db, ownerId, "Hero Portrait.png", "image/png", AssetType.Image, 2048, "/hero.png", {
    visibility: AssetVisibility.Public,
    width: 800,
    height: 400,
    duration_secs: 12,
    alt_text: "golden hero",
    license: "CC-BY-4.0",
    content_hash: "hash-a",
    phash: "ph-a",
    created_at: "2026-05-10T08:00:00Z",
  },);

  allyId = await insertAssets(db, ownerId, "Ally Card.png", "image/webp", AssetType.Image, 512, "/ally.webp", {
    visibility: AssetVisibility.Private,
    width: 300,
    height: 300,
    created_at: "2026-04-01T08:00:00Z",
  },);

  archivedId = await insertAssets(db, ownerId, "Old Draft.png", "image/png", AssetType.Image, 64, "/old.png", {
    visibility: AssetVisibility.Private,
    width: 100,
    height: 100,
    created_at: "2026-03-01T00:00:00Z",
    archived_at: "2026-03-01T00:00:00Z",
  },);

  untaggedId = await insertAssets(db, ownerId, "Plain.png", "text/plain", AssetType.Other, 8, "/plain.txt", {
    visibility: AssetVisibility.Private,
  },);

  await insertAssetTags(db, heroId, "Hero", { scope: "global", },);
  await insertAssetTags(db, heroId, "duo", { scope: "user", owner_id: ownerId, },);
  await insertAssetTags(db, heroId, "someone", { scope: "user", owner_id: strangerId, },);
  await insertAssetLinks(db, heroId, AssetLinkEntity.Actor, actorId,);
  await insertAssetLinks(db, allyId, AssetLinkEntity.Actor, actorId,);
  await insertAssetLinks(db, allyId, AssetLinkEntity.Chat, chatId,);
},);

afterAll(async () => {
  await db.destroy();
  sqlite.close();
},);

async function predicateIds(
  conditions: AssetDslCondition[],
  userId: string | null = ownerId,
): Promise<string[]> {
  let qb = db.selectFrom("assets",).select("assets.id as id",);
  for (const predicate of buildAssetDslPredicates({ conditions, }, userId,)) { qb = qb.where(predicate,); }
  const rows = await qb.execute();
  return rows.map((row,) => row.id).sort();
}

describe("buildAssetDslPredicates", () => {
  test("text predicates cover every column", async () => {
    const cases: [AssetDslCondition, string[],][] = [
      [{ field: "text", column: "type", value: "image", negated: false, }, [archivedId, allyId, heroId,],],
      [{ field: "text", column: "mime", value: "image", negated: false, }, [archivedId, allyId, heroId,],],
      [{ field: "text", column: "filename", value: "hero", negated: false, }, [heroId,],],
      [{ field: "text", column: "ext", value: ".png", negated: false, }, [allyId, archivedId, heroId, untaggedId,],],
      [{ field: "text", column: "caption", value: "golden", negated: false, }, [heroId,],],
      [{ field: "text", column: "license", value: "CC-BY", negated: false, }, [heroId,],],
      [{ field: "text", column: "hash", value: "ph-a", negated: false, }, [heroId,],],
      [{ field: "text", column: "visibility", value: "PUBLIC", negated: false, }, [heroId,],],
      [{ field: "text", column: "tag", value: "hero", negated: false, }, [heroId,],],
      [{ field: "text", column: "tag", value: "duo", negated: false, }, [heroId,],],
      [{ field: "text", column: "tag", value: "someone", negated: false, }, [],],
      [{ field: "text", column: "type", value: "image", negated: true, }, [untaggedId,],],
    ];

    for (const [condition, expected,] of cases) {
      const ids = await predicateIds([condition,],);
      expect(ids.sort(), `${JSON.stringify(condition,)}`,).toEqual([...expected,].sort(),);
    }

    expect(await predicateIds([{ field: "text", column: "tag", value: "someone", negated: false, },], null,),)
      .toEqual([],);

    expect(await predicateIds([{ field: "text", column: "tag", value: "someone", negated: false, },], strangerId,),)
      .toEqual([heroId,],);
  });

  test("numeric, dims, aspect and created predicates", async () => {
    const cases: [AssetDslCondition, string[],][] = [
      [{ field: "number", column: "width", operator: "eq", values: [800,], negated: false, }, [heroId,],],
      [{ field: "number", column: "height", operator: "gt", values: [300,], negated: false, }, [heroId,],],
      [{ field: "number", column: "height", operator: "gte", values: [300,], negated: false, }, [allyId, heroId,],],
      [{ field: "number", column: "width", operator: "lt", values: [200,], negated: false, }, [archivedId,],],
      [{ field: "number", column: "width", operator: "lte", values: [300,], negated: false, }, [allyId, archivedId,],],
      [{ field: "number", column: "size_bytes", operator: "range", values: [100, 1000,], negated: false, }, [
        allyId,
      ],],
      [{ field: "number", column: "duration_secs", operator: "eq", values: [12,], negated: false, }, [heroId,],],
      [{ field: "dims", width: 800, height: 400, negated: false, }, [heroId,],],
      [{ field: "aspect", operator: "eq", values: [2,], negated: false, }, [heroId,],],
      [{ field: "aspect", operator: "range", values: [1, 3,], negated: false, }, [
        allyId,
        archivedId,
        heroId,
      ],],
      [{ field: "aspect", operator: "gt", values: [1,], negated: false, }, [heroId,],],
      [{ field: "aspect", operator: "range", values: [1,], negated: false, }, [],],
      [{ field: "created", operator: "eq", values: ["2026-05-10",], negated: false, }, [heroId,],],
      [{ field: "created", operator: "gt", values: ["2026-04-15",], negated: false, }, [heroId, untaggedId,],],
      [{ field: "created", operator: "gte", values: ["2026-04-01",], negated: false, }, [
        allyId,
        heroId,
        untaggedId,
      ],],
      [{ field: "created", operator: "lt", values: ["2026-04-15",], negated: false, }, [allyId, archivedId,],],
      [{ field: "created", operator: "lte", values: ["2026-04-01",], negated: false, }, [allyId, archivedId,],],
      [{ field: "created", operator: "lte", values: ["2026-04-02",], negated: true, }, [heroId, untaggedId,],],
      [{ field: "created", operator: "range", values: ["2026-04-01", "2026-05-10",], negated: false, }, [
        allyId,
        heroId,
      ],],
      [{ field: "created", operator: "eq", values: [], negated: false, }, [],],
    ];

    for (const [condition, expected,] of cases) {
      const ids = await predicateIds([condition,],);
      expect(ids.sort(), `${JSON.stringify(condition,)}`,).toEqual([...expected,].sort(),);
    }
  });

  test("archived, owner, belongs-to, co-linked, never and negation", async () => {
    const cases: [AssetDslCondition, string[],][] = [
      [{ field: "archived", value: true, negated: false, }, [archivedId,],],
      [{ field: "archived", value: false, negated: false, }, [allyId, heroId, untaggedId,],],
      [{ field: "archived", value: false, negated: true, }, [archivedId,],],
      [{ field: "owner", ids: [ownerId,], negated: false, }, [allyId, archivedId, heroId, untaggedId,],],
      [{ field: "owner", ids: [strangerId,], negated: true, }, [allyId, archivedId, heroId, untaggedId,],],
      [{ field: "belongs-to", entityType: AssetLinkEntity.Actor, ids: [actorId,], negated: false, }, [
        allyId,
        heroId,
      ],],
      [{ field: "belongs-to", entityType: AssetLinkEntity.Actor, ids: [actorId,], negated: true, }, [
        archivedId,
        untaggedId,
      ],],
      [{ field: "co-linked", assetIds: [allyId,], negated: false, }, [heroId,],],
      [{ field: "co-linked", assetIds: [untaggedId,], negated: false, }, [],],
      [{ field: "never", }, [],],
    ];

    for (const [condition, expected,] of cases) {
      const ids = await predicateIds([condition,],);
      expect(ids.sort(), `${JSON.stringify(condition,)}`,).toEqual([...expected,].sort(),);
    }
  });
});

describe("compileAssetClauses", () => {
  test("resolvable text, numeric, dims, aspect, created, archived and owner clauses", async () => {
    const fieldsFor = async (query: string,): Promise<string[]> => {
      const compiled = await compileAssetClauses(db, parseDsl(query,).clauses, ownerId,);
      return compiled.filter.conditions.map((c,) => c.field);
    };

    // The parser caps clauses per query, so tag rides its own call.
    expect(
      await fieldsFor(
        "type:image mime:image filename:hero ext:png caption:golden license:CC hash:hash-a visibility:public",
      ),
    )
      .toEqual(Array(8,).fill("text",),);

    expect(await fieldsFor("tag:Hero",),).toEqual(["text",],);
    expect(await fieldsFor("width:800 height:>=300 size:2kb duration:10s",),).toEqual(Array(4,).fill("number",),);
    expect(await fieldsFor("dims:800x400 aspect:2 created:>=2026-05-01 archived:true",),).toEqual([
      "dims",
      "aspect",
      "created",
      "archived",
    ],);

    expect(await fieldsFor("archived:false owner:me created-by:me",),).toEqual(["archived", "owner", "owner",],);
    expect(await fieldsFor("belongs-to:actor:Barkeep co-linked:Ally",),).toEqual(["belongs-to", "co-linked",],);
    expect(
      await fieldsFor('belongs-to:chat:"Tavern Tales" belongs-to:character:Barkeep belongs-to:world:"Tavern World"',),
    )
      .toEqual(["belongs-to", "belongs-to", "belongs-to",],);

    const anonWorld = await compileAssetClauses(
      db,
      parseDsl('belongs-to:world:"Tavern World"',).clauses,
      null,
    );

    expect(anonWorld.filter.conditions.map((c,) => c.field),).toEqual(["belongs-to",],);

    const { filter, } = await compileAssetClauses(
      db,
      parseDsl("type:image tag:hero caption:golden",).clauses,
      ownerId,
    );

    expect(await predicateIds(filter.conditions,),).toEqual([heroId,],);
  });

  test("unresolved values compile to never with a notice", async () => {
    const clauses: DslClause[] = [
      { field: "width", negated: false, operator: "eq", values: [{ raw: "abc", },], },
      { field: "dims", negated: false, operator: "eq", values: [{ raw: "800x", },], },
      { field: "aspect", negated: false, operator: "eq", values: [{ raw: "wide", },], },
      { field: "created", negated: false, operator: "eq", values: [{ raw: "", },], },
      { field: "archived", negated: false, operator: "eq", values: [{ raw: "maybe", },], },
      { field: "owner", negated: false, operator: "eq", values: [{ raw: "no-such-user", },], },
      { field: "belongs-to", negated: false, operator: "eq", values: [{ raw: "no-colon", },], },
      { field: "belongs-to", negated: false, operator: "eq", values: [{ raw: "bogus:x", },], },
      { field: "belongs-to", negated: false, operator: "eq", values: [{ raw: "asset:no-such-asset", },], },
      { field: "co-linked", negated: false, operator: "eq", values: [{ raw: "no-such-asset", },], },
    ];

    const { filter, notices, } = await compileAssetClauses(db, clauses, ownerId,);
    expect(notices.map((n,) => n.code),).toEqual(Array(10,).fill("unresolved-value",),);
    expect(filter.conditions.every((c,) => c.field === "never"),).toBe(true,);
    expect(await predicateIds(filter.conditions,),).toEqual([],);
  });

  test("anonymous owner:me is unresolved; in: and unsupported surfaces are skipped", async () => {
    const clauses: DslClause[] = [
      { field: "owner", negated: false, operator: "eq", values: [{ raw: "me", },], },
      { field: "in", negated: false, operator: "eq", values: [{ raw: "assets", },], },
      { field: "mode", negated: false, operator: "eq", values: [{ raw: "solo", },], },
    ];

    const { filter, notices, } = await compileAssetClauses(db, clauses, null,);
    expect(notices.map((n,) => n.code),).toEqual(["unresolved-value",],);
    expect(filter.conditions,).toEqual([{ field: "never", },],);
  });
});

describe("createAssetProviders with a DSL filter", () => {
  test("browse (empty q) honors the filter, the minScore gate and archived reinclusion", async () => {
    const { fuzzy, } = createAssetProviders(db,);
    const scope = { kind: "assets", userId: ownerId, } as const;
    const archivedOnly = { conditions: [{ field: "archived", value: true, negated: false, },], } as never;

    const browsed = await fuzzy({ q: "", mode: "fuzzy", filters: { assetDsl: archivedOnly, }, }, scope,);
    expect(browsed.map((h,) => h.id),).toEqual([archivedId,],);

    const gated = await fuzzy({ q: "", mode: "fuzzy", minScore: 2, filters: { assetDsl: archivedOnly, }, }, scope,);
    expect(gated,).toEqual([],);

    const defaultBrowse = await fuzzy({ q: "", mode: "fuzzy", }, scope,);
    expect(defaultBrowse.map((h,) => h.id),).not.toContain(archivedId,);
  });

  test("exact lookup applies the filter and can re-include archived rows", async () => {
    const { exact, } = createAssetProviders(db,);
    const scope = { kind: "assets", userId: ownerId, } as const;
    const archivedFilter = { conditions: [{ field: "archived", value: false, negated: true, },], } as never;

    const reincluded = await exact(
      { q: archivedId, mode: "exact", filters: { assetDsl: archivedFilter, }, },
      scope,
    );

    expect(reincluded.map((h,) => h.id),).toEqual([archivedId,],);

    const defaultExact = await exact({ q: archivedId, mode: "exact", }, scope,);
    expect(defaultExact,).toEqual([],);

    const malformed = await exact(
      { q: heroId, mode: "exact", filters: { assetDsl: { conditions: "nope", }, }, },
      scope,
    );

    expect(malformed.map((h,) => h.id),).toEqual([heroId,],);
  });

  test("non-asset scopes return no hits", async () => {
    const { exact, fuzzy, } = createAssetProviders(db,);
    const scope = { kind: "chats", userId: ownerId, } as never;
    expect(await exact({ q: heroId, mode: "exact", }, scope,),).toEqual([],);
    expect(await fuzzy({ q: "hero", mode: "fuzzy", }, scope,),).toEqual([],);
  });

  test("admin scope bypasses the visibility filter", async () => {
    const { exact, } = createAssetProviders(db,);
    const asAdmin = await exact(
      { q: untaggedId, mode: "exact", },
      { kind: "assets", userId: strangerId, isAdmin: true, },
    );

    expect(asAdmin.map((h,) => h.id),).toEqual([untaggedId,],);

    const asStranger = await exact({ q: untaggedId, mode: "exact", }, { kind: "assets", userId: strangerId, },);
    expect(asStranger,).toEqual([],);
  });
});
