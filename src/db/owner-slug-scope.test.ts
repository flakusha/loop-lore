// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Tests for the shared owner-slug predicate: one builder, two scopes. */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import { isExactOwnerScope, ownerSlugExpression, } from "./owner-slug-scope";
import type { DB, } from "./schema";

describe("ownerSlugExpression", () => {
  let fixture: TestDb;
  let db: Kysely<DB>;

  beforeEach(async () => {
    fixture = await createTestDb();
    db = fixture.db;
  },);

  afterEach(async () => {
    await destroyTestDb(fixture,);
  },);

  const sqlFor = (scope: Parameters<typeof ownerSlugExpression>[2],): string =>
    db.selectFrom("generation_attempts",).select("id",)
      .where((eb,) => ownerSlugExpression(eb, eb.ref("owner_slug",), scope,))
      .compile().sql;

  test("exact scope matches the one slug and never ownerless rows", () => {
    expect(sqlFor({ ownerSlug: "retired-a", },),).toBe(
      'select "id" from "generation_attempts" where "owner_slug" = ?',
    );

    expect(isExactOwnerScope({ ownerSlug: "retired-a", },),).toBe(true,);
  });

  test("boot scope matches own plus ownerless rows", () => {
    expect(sqlFor({ instanceSlug: "instance-a", },),).toBe(
      'select "id" from "generation_attempts" where ("owner_slug" = ? or "owner_slug" is null)',
    );

    expect(isExactOwnerScope({ instanceSlug: "instance-a", },),).toBe(false,);
  });

  test("boot scope without identity matches ownerless rows only", () => {
    expect(sqlFor({ instanceSlug: null, },),).toBe(
      'select "id" from "generation_attempts" where "owner_slug" is null',
    );

    expect(sqlFor({},),).toBe(
      'select "id" from "generation_attempts" where "owner_slug" is null',
    );

    expect(isExactOwnerScope({},),).toBe(false,);
  });
});
