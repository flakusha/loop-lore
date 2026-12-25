// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  applyGalleryAssetFilters,
  buildGalleryFacets,
  filterGalleryAssetType,
  sortGalleryRows,
} from "./gallery-query";
import type { GalleryAssetDbRow, } from "./gallery-query";

let db: Kysely<DB>;

async function freshDb(): Promise<Kysely<DB>> {
  ({ db, } = await createTestDb());
  return db;
}

afterEach(async () => {
  await db?.destroy();
},);

function row(filename: string, created_at: string,): GalleryAssetDbRow {
  return { filename, created_at, } as GalleryAssetDbRow;
}

describe("sortGalleryRows", () => {
  test("sorts by filename for name, and by created_at for newest/oldest", () => {
    const rows = [row("b.png", "2024-01-02",), row("a.png", "2024-01-03",), row("c.png", "2024-01-01",),];
    expect(sortGalleryRows(rows, "name",).map((r,) => r.filename),).toEqual(["a.png", "b.png", "c.png",],);
    expect(sortGalleryRows(rows, "newest",).map((r,) => r.filename),).toEqual(["a.png", "b.png", "c.png",],);
    expect(sortGalleryRows(rows, "oldest",).map((r,) => r.filename),).toEqual(["c.png", "b.png", "a.png",],);
  });

  test("breaks created_at ties by filename and never mutates the input", () => {
    const rows = [row("z.png", "2024-01-01",), row("y.png", "2024-01-01",),];
    expect(sortGalleryRows(rows, "newest",).map((r,) => r.filename),).toEqual(["y.png", "z.png",],);
    expect(rows.map((r,) => r.filename),).toEqual(["z.png", "y.png",],);
  });
});

describe("buildGalleryFacets", () => {
  test("counts asset types and tag names across rows", () => {
    const facets = buildGalleryFacets(
      [
        { id: "1", asset_type: "image", },
        { id: "2", asset_type: "image", },
        { id: "3", asset_type: "audio", },
      ] as never,
      new Map([
        ["1", ["cat", "cute",],],
        ["2", ["cat",],],
        ["3", [],],
      ],),
    );

    expect(facets.types,).toEqual({ image: 2, audio: 1, },);
    expect(facets.tags,).toEqual({ cat: 2, cute: 1, },);
  });

  test("empty inputs yield empty facets", () => {
    expect(buildGalleryFacets([], new Map(),),).toEqual({ types: {}, tags: {}, },);
  });
});

describe("query-builder filters", () => {
  test("filterGalleryAssetType narrows only for a valid type param", async () => {
    const base = await freshDb();
    const qb = base.selectFrom("assets",).selectAll();
    const sqlOf = (q: typeof qb,): string => q.compile().sql;

    expect(sqlOf(filterGalleryAssetType(qb, "image",),),).toContain("asset_type",);
    expect(sqlOf(filterGalleryAssetType(qb, "all",),),).toBe(sqlOf(qb,),);
    expect(sqlOf(filterGalleryAssetType(qb, null,),),).toBe(sqlOf(qb,),);
    expect(sqlOf(filterGalleryAssetType(qb, "bogus",),),).toBe(sqlOf(qb,),);
  });

  test("applyGalleryAssetFilters joins asset_links for a valid entity filter and skips it otherwise", async () => {
    const base = await freshDb();
    const qb = base.selectFrom("assets",).selectAll();
    const baseFilters = { actorId: null, isAdmin: true, entityType: null, entityId: null, tag: null, };

    expect(applyGalleryAssetFilters(qb, baseFilters,).compile().sql,).toBe(qb.compile().sql,);

    const linked = applyGalleryAssetFilters(qb, { ...baseFilters, entityType: "actor", entityId: "actor-1", },);
    expect(linked.compile().sql,).toContain("asset_links",);

    const badEntity = applyGalleryAssetFilters(qb, { ...baseFilters, entityType: "nope", entityId: "actor-1", },);
    expect(badEntity.compile().sql,).toBe(qb.compile().sql,);
  });

  test("applyGalleryAssetFilters adds a visible-tag EXISTS for a tag param and skips all", async () => {
    const base = await freshDb();
    const qb = base.selectFrom("assets",).selectAll();
    const baseFilters = { actorId: "user-1", isAdmin: true, entityType: null, entityId: null, tag: "cat", };

    expect(applyGalleryAssetFilters(qb, baseFilters,).compile().sql,).toContain("asset_tags",);
    expect(applyGalleryAssetFilters(qb, { ...baseFilters, tag: "all", },).compile().sql,).toBe(qb.compile().sql,);
    expect(applyGalleryAssetFilters(qb, { ...baseFilters, tag: null, },).compile().sql,).toBe(qb.compile().sql,);
  });
});
