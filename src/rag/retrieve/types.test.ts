// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { describe, expect, test, } from "bun:test";
import { Kysely, } from "kysely";
import { createSqliteDialect, type DB, } from "../../db";
import { buildRetrieveScopeClause, compareChunkId, normalizeRetrieveScope, } from "./types";

describe("compareChunkId", () => {
  test("orders by code point for deterministic tie breaks", () => {
    expect(compareChunkId("a", "b",),).toBeLessThan(0,);
    expect(compareChunkId("b", "a",),).toBeGreaterThan(0,);
    expect(compareChunkId("a", "a",),).toBe(0,);
    expect(compareChunkId("a10", "a2",),).toBeLessThan(0,);
  });
});

describe("normalizeRetrieveScope", () => {
  test("returns null when no ownership dimension is set (default deny)", () => {
    expect(normalizeRetrieveScope(undefined,),).toBeNull();
    expect(normalizeRetrieveScope({},),).toBeNull();
    expect(normalizeRetrieveScope({ userId: "   ", },),).toBeNull();
  });

  test("trims dimensions and defaults visibility to private", () => {
    const scope = normalizeRetrieveScope({ userId: " u1 ", chatId: "c1", },);
    expect(scope?.userId,).toBe("u1",);
    expect(scope?.chatId,).toBe("c1",);
    expect(scope?.worldId,).toBeUndefined();
    expect(scope?.visibility,).toBe("private",);
  });

  test("preserves an explicit visibility tier", () => {
    const scope = normalizeRetrieveScope({ worldId: "w1", visibility: "shared", },);
    expect(scope?.visibility,).toBe("shared",);
  });
});

describe("buildRetrieveScopeClause", () => {
  test("compiles visibility plus each set dimension in order", async () => {
    const db = new Kysely<DB>({
      dialect: createSqliteDialect(new Database(":memory:",),),
    },);

    try {
      const scope = normalizeRetrieveScope({ userId: "u1", chatId: "c1", },);
      expect(scope,).not.toBeNull();
      const compiled = buildRetrieveScopeClause(scope!, "d",).compile(db,);
      expect(compiled.sql,).toContain('"d"."visibility"',);
      expect(compiled.sql,).toContain("IS NULL",);
      // R2-1 participant sharing binds the chat id twice: once in the
      // relaxed user clause, once in the chat dimension itself.
      expect(compiled.parameters,).toEqual(["private", "u1", "c1", "c1", "public",],);
    } finally {
      await db.destroy();
    }
  });

  test("omits dimensions that are not set", async () => {
    const db = new Kysely<DB>({
      dialect: createSqliteDialect(new Database(":memory:",),),
    },);

    try {
      const scope = normalizeRetrieveScope({ worldId: "w1", },);
      const compiled = buildRetrieveScopeClause(scope!,).compile(db,);
      expect(compiled.parameters,).toEqual(["private", "w1", "public", "w1",],);
    } finally {
      await db.destroy();
    }
  });
});
