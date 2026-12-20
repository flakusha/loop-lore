// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../db";
import { createTestDb, destroyTestDb, } from "../test-utils/create-test-db";
import { insertActors, } from "../test-utils/insert-helpers";
import { DSL_FIELDS, } from "./dsl";
import {
  clearSuggestCache,
  SUGGEST_CANDIDATE_CAP,
  SUGGEST_MIN_CHARS,
  SUGGEST_SOURCES,
  suggestValues,
} from "./suggest";

let db: Kysely<DB>;
let sqlite: Database;

beforeAll(async () => {
  ({ db, sqlite, } = await createTestDb());
},);

afterAll(async () => {
  await destroyTestDb({ db, sqlite, },);
},);

beforeEach(() => {
  clearSuggestCache();
},);

describe("suggest values", () => {
  test("prefixes shorter than the minimum are ignored before any source runs", async () => {
    const short = "a".repeat(SUGGEST_MIN_CHARS - 1,);
    expect(
      await suggestValues(db, { userId: "u1", isAdmin: false, field: "name", q: short, limit: 5, },),
    ).toEqual([],);
  });

  test("every registered source maps to a supported registry field", () => {
    for (const [field, source,] of Object.entries(SUGGEST_SOURCES,)) {
      const spec = DSL_FIELDS[field];
      expect(spec,).toBeDefined();
      expect(spec?.surfaces[source.surface]?.status,).not.toBe("missing",);
    }
  });

  test("a surface mismatch or unknown field has no suggestions", async () => {
    expect(
      await suggestValues(db, {
        userId: "u1",
        isAdmin: false,
        field: "name",
        surface: "assets",
        q: "ab",
        limit: 5,
      },),
    ).toEqual([],);

    expect(
      await suggestValues(db, { userId: "u1", isAdmin: false, field: "nope", q: "ab", limit: 5, },),
    ).toEqual([],);
  });

  test("the candidate prefilter caps results below the requested limit", async () => {
    for (let i = 0; i < SUGGEST_CANDIDATE_CAP + 3; i += 1) {
      await insertActors(db, "capname-" + String(i,).padStart(2, "0",), { owner_id: null, },);
    }

    const items = await suggestValues(db, {
      userId: "u1",
      isAdmin: false,
      field: "name",
      q: "capname",
      limit: SUGGEST_CANDIDATE_CAP + 10,
    },);

    expect(items.length,).toBe(SUGGEST_CANDIDATE_CAP,);
  });
});
