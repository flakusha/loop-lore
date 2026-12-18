// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for assets/service/find-similar.ts.
 *
 * Contract: only same-version, well-formed hashes are compared; results stay
 * inside one owner; ordering is distance then id with an inclusive threshold
 * and a hard limit. Nothing is ever merged or deleted.
 */
import { describe, expect, test, } from "bun:test";
import { AssetType, } from "../../../../../src/db/enums";
import { createTestDb, } from "../../../../../src/test-utils/create-test-db";
import { insertAssets, insertUsers, } from "../../../../../src/test-utils/insert-helpers";
import {
  findSimilarAssets,
  findSimilarForOwner,
  hammingDistance,
  parseDHash,
  rankSimilarHashes,
} from "./find-similar";

const hash = (hex: string,): string => `dhash8x8:v1:${hex}`;

describe("parseDHash", () => {
  test("parses a well-formed stored value", () => {
    expect(parseDHash(hash("000000000000000f",),),).toBe(0xfn,);
  });

  test("rejects NULL, malformed and other-version values", () => {
    expect(parseDHash(null,),).toBeNull();
    expect(parseDHash(undefined,),).toBeNull();
    expect(parseDHash("",),).toBeNull();
    expect(parseDHash("dhash8x8:v1:xyz",),).toBeNull();
    expect(parseDHash("dhash8x8:v1:0000",),).toBeNull();
    expect(parseDHash("dhash8x8:v1:FFFFFFFFFFFFFFFF",),).toBeNull();
    expect(parseDHash("dhash8x8:v2:0000000000000000",),).toBeNull();
    expect(parseDHash("phash:v1:0000000000000000",),).toBeNull();
  });
});

describe("hammingDistance", () => {
  test("is zero for identical hashes and counts differing bits", () => {
    const zero = parseDHash(hash("0000000000000000",),)!;
    expect(hammingDistance(zero, zero,),).toBe(0,);
    expect(hammingDistance(zero, parseDHash(hash("0000000000000007",),)!,),).toBe(3,);
    expect(hammingDistance(zero, parseDHash(hash("ffffffffffffffff",),)!,),).toBe(64,);
  });
});

describe("rankSimilarHashes", () => {
  const target = hash("0000000000000000",);

  test("includes the threshold boundary and excludes one bit beyond", () => {
    const candidates = [{ id: "near", phash: hash("0000000000000007",), },]; // distance 3
    expect(rankSimilarHashes(target, candidates, { maxDistance: 3, },),).toHaveLength(1,);
    expect(rankSimilarHashes(target, candidates, { maxDistance: 2, },),).toHaveLength(0,);
  });

  test("skips NULL, malformed and different-version candidates", () => {
    const ranked = rankSimilarHashes(target, [
      { id: "null", phash: null, },
      { id: "bad", phash: "dhash8x8:v1:nope", },
      { id: "v2", phash: "dhash8x8:v2:0000000000000000", },
      { id: "ok", phash: hash("0000000000000000",), },
    ],);
    expect(ranked.map((r,) => r.id),).toEqual(["ok",],);
  });

  test("orders by distance then id and caps at the limit", () => {
    const ranked = rankSimilarHashes(target, [
      { id: "c", phash: hash("0000000000000003",), }, // distance 2
      { id: "b", phash: hash("0000000000000001",), }, // distance 1
      { id: "a", phash: hash("0000000000000001",), }, // distance 1
    ], { limit: 2, },);
    expect(ranked.map((r,) => r.id),).toEqual(["a", "b",],);
    expect(ranked.map((r,) => r.distance),).toEqual([1, 1,],);
  });

  test("returns nothing for a bad target or a non-positive limit", () => {
    expect(rankSimilarHashes("nope", [{ id: "a", phash: hash("0000000000000000",), },],),).toEqual([],);
    expect(rankSimilarHashes(target, [{ id: "a", phash: target, },], { limit: 0, },),).toEqual([],);
  });
});

describe("findSimilarAssets", () => {
  test("stays within the source owner and excludes the source", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await insertUsers(db, "finder-a", "Finder A",);
      await insertUsers(db, "finder-b", "Finder B",);
      const ownerA = await db.selectFrom("users",).select("id",).where("username", "=", "finder-a",)
        .executeTakeFirstOrThrow();
      const ownerB = await db.selectFrom("users",).select("id",).where("username", "=", "finder-b",)
        .executeTakeFirstOrThrow();

      const seed = (ownerId: string, filename: string, phash: string | null,) =>
        insertAssets(db, ownerId, filename, "image/png", AssetType.Image, 10, `raw/aa/bb/${filename}`, { phash, },);

      const source = await seed(ownerA.id, "source.png", hash("0000000000000000",),);
      const close = await seed(ownerA.id, "close.png", hash("0000000000000001",),);
      const far = await seed(ownerA.id, "far.png", hash("ffffffffffffffff",),);
      const noHash = await seed(ownerA.id, "none.png", null,);
      await seed(ownerB.id, "other-owner.png", hash("0000000000000000",),);

      const ranked = await findSimilarAssets(db, source, { maxDistance: 4, },);
      expect(ranked.map((r,) => r.id),).toEqual([close,],);
      expect(ranked[0]!.distance,).toBe(1,);

      // All hashes of the owner are candidates, so a wide threshold sees them.
      const wide = await findSimilarAssets(db, source, { maxDistance: 64, },);
      expect(wide.map((r,) => r.id),).toEqual([close, far,],);
      expect(wide.some((r,) => r.id === noHash || r.id === source),).toBe(false,);
    } finally {
      sqlite.close();
    }
  });

  test("returns nothing for a missing asset or one without a hash", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await insertUsers(db, "finder-null", "Finder Null",);
      const owner = await db.selectFrom("users",).select("id",).where("username", "=", "finder-null",)
        .executeTakeFirstOrThrow();
      const noHash = await insertAssets(db, owner.id, "none.png", "image/png", AssetType.Image, 10, "raw/aa/bb/n.png",);

      expect(await findSimilarAssets(db, noHash,),).toEqual([],);
      expect(await findSimilarAssets(db, crypto.randomUUID(),),).toEqual([],);
    } finally {
      sqlite.close();
    }
  });

  test("findSimilarForOwner queries one owner by hash", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await insertUsers(db, "finder-hash", "Finder Hash",);
      const owner = await db.selectFrom("users",).select("id",).where("username", "=", "finder-hash",)
        .executeTakeFirstOrThrow();
      const a = await insertAssets(db, owner.id, "a.png", "image/png", AssetType.Image, 10, "raw/aa/bb/a.png", {
        phash: hash("0000000000000000",),
      },);
      const b = await insertAssets(db, owner.id, "b.png", "image/png", AssetType.Image, 10, "raw/aa/bb/b.png", {
        phash: hash("0000000000000003",),
      },);

      const ranked = await findSimilarForOwner(db, owner.id, hash("0000000000000000",), { maxDistance: 1, },);
      expect(ranked.map((r,) => r.id),).toEqual([a,],);
      const all = await findSimilarForOwner(db, owner.id, hash("0000000000000000",), { maxDistance: 64, },);
      expect(all.map((r,) => r.id),).toEqual([a, b,],);

      const withExclude = await findSimilarForOwner(db, owner.id, hash("0000000000000000",), {
        maxDistance: 2,
        excludeId: a,
      },);
      expect(withExclude.map((r,) => r.id),).toEqual([b,],);
    } finally {
      sqlite.close();
    }
  });
});
