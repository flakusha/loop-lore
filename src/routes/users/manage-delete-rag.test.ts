// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** User delete removes RAG documents scoped to the deleted user. */
import { describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { createTestDb, destroyTestDb, } from "../../test-utils/create-test-db";
import { insertRagDocuments, insertUsers, } from "../../test-utils/insert-helpers";
import { manageRoutes, } from "./manage";

function makeApp(db: Kysely<DB>,) {
  const app = new Elysia({ name: "test-manage-delete", },);
  app.derive((): { userId: string; userRole: string } => ({
    userId: "acting-admin",
    userRole: "admin",
  }));

  return app.use(manageRoutes({ database: db, config: {} as Config, }, "/api",),);
}

describe("manageRoutes user delete", () => {
  test("removes RAG documents scoped to the deleted user only", async () => {
    const fixture = await createTestDb();
    try {
      const target = await insertUsers(fixture.db, "target", "Target", {},);
      const other = await insertUsers(fixture.db, "other", "Other", {},);
      const docId = await insertRagDocuments(fixture.db, "manual", "u:target", "hash", "ready", 1, 1, {
        scope_user_id: target,
      },);

      const otherDocId = await insertRagDocuments(fixture.db, "manual", "u:other", "hash", "ready", 1, 1, {
        scope_user_id: other,
      },);

      const res = await makeApp(fixture.db,).handle(
        new Request(`http://localhost/api/users/${target}`, { method: "DELETE", },),
      );

      expect(res.status,).toBe(204,);

      expect(await fixture.db.selectFrom("users",).select("id",).where("id", "=", target,).executeTakeFirst(),)
        .toBeUndefined();

      expect(
        await fixture.db.selectFrom("rag_documents",).select("id",).where("id", "=", docId,).executeTakeFirst(),
      ).toBeUndefined();

      expect(
        await fixture.db.selectFrom("rag_documents",).select("id",).where("id", "=", otherDocId,).executeTakeFirst(),
      ).toBeDefined();
    } finally {
      await destroyTestDb(fixture,);
    }
  });
});
