// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Regression: the v1 delete path must not remove the last admin. */
import { describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { createTestDb, destroyTestDb, } from "../../test-utils/create-test-db";
import { insertUsers, } from "../../test-utils/insert-helpers";
import { manageRoutes, } from "./manage";

function makeApp(db: Kysely<DB>,) {
  const app = new Elysia({ name: "test-manage-last-admin", },);
  app.derive((): { userId: string; userRole: string } => ({
    userId: "acting-admin",
    userRole: "admin",
  }));

  return app.use(manageRoutes({ database: db, config: {} as Config, }, "/api",),);
}

describe("manageRoutes last-admin guard", () => {
  test("DELETE /api/users/:id refuses to delete the last admin", async () => {
    const fixture = await createTestDb();
    try {
      const target = await insertUsers(fixture.db, "root", "Root", { role: "admin", },);
      const res = await makeApp(fixture.db,).handle(
        new Request(`http://localhost/api/users/${target}`, { method: "DELETE", },),
      );

      expect(res.status,).toBe(400,);
      const row = await fixture.db.selectFrom("users",).select("id",).where("id", "=", target,).executeTakeFirst();
      expect(row?.id,).toBe(target,);
    } finally {
      await destroyTestDb(fixture,);
    }
  });

  test("DELETE refuses when the only other admin is disabled", async () => {
    const fixture = await createTestDb();
    try {
      const target = await insertUsers(fixture.db, "root", "Root", { role: "admin", },);
      await insertUsers(fixture.db, "sidelined", "Sidelined", { role: "admin", status: "disabled", },);
      const res = await makeApp(fixture.db,).handle(
        new Request(`http://localhost/api/users/${target}`, { method: "DELETE", },),
      );

      expect(res.status,).toBe(400,);
    } finally {
      await destroyTestDb(fixture,);
    }
  });

  test("parallel deletes of two admins leave exactly one admin", async () => {
    const adminA = crypto.randomUUID();
    const adminB = crypto.randomUUID();
    const admins: Set<string> = new Set([adminA, adminB,],);

    // Force both unguarded callers past the count check before either delete.
    // Transactions run serially on the real DB; the fake models that ordering.
    let waiting = 0;
    let release: (() => void) | null = null;
    const gate = async () => {
      waiting += 1;
      if (waiting === 2) {
        waiting = 0;
        const notify = release!;
        release = null;
        notify();
        return;
      }

      await new Promise<void>((resolve,) => {
        release = resolve;
      },);
    };

    interface Query {
      select(selection: unknown,): Query;
      where(column: string, op: string, value: unknown,): Query;
      executeTakeFirst(): Promise<{ role?: string; status?: string; count?: number } | undefined>;
    }
    let queue = Promise.resolve();
    const makeDb = (gated: boolean,): object => {
      const query = (): Query => {
        let selection: unknown;
        let targetId: string | undefined;
        const q: Query = {
          select(value,) {
            selection = value;
            return q;
          },
          where(_column, _op, value,) {
            targetId = value as string;
            return q;
          },
          async executeTakeFirst() {
            if (gated) { await gate(); }
            if (selection === "role" || Array.isArray(selection,)) {
              return targetId && admins.has(targetId,) ? { role: "admin", status: "active", } : undefined;
            }

            const excluded = targetId && admins.has(targetId,) ? 1 : 0;
            return { count: admins.size - excluded, };
          },
        };

        return q;
      };

      return {
        fn: {
          count: (column: string,) => ({ as: (_alias: string,) => ({ count: column, }), }),
        },
        selectFrom: () => query(),
        deleteFrom: () => ({
          where: (_column: string, _op: string, value: unknown,) => ({
            execute: async () => {
              admins.delete(value as string,);
            },
          }),
        }),
        transaction: () => ({
          execute: <T,>(fn: (trx: object,) => Promise<T>,): Promise<T> => {
            const run = queue.then(() => fn(makeDb(false,),));
            queue = run.then(() => undefined, () => undefined,);
            return run;
          },
        }),
      };
    };

    const app = makeApp(makeDb(true,) as unknown as Kysely<DB>,);
    const [first, second,] = await Promise.all([
      app.handle(new Request(`http://localhost/api/users/${adminA}`, { method: "DELETE", },),),
      app.handle(new Request(`http://localhost/api/users/${adminB}`, { method: "DELETE", },),),
    ],);

    expect([first.status, second.status,].sort(),).toEqual([204, 400,],);
    expect(admins.size,).toBe(1,);
  });

  test("DELETE /api/users/:id deletes only user-scoped RAG documents (Y-2/B2)", async () => {
    const fixture = await createTestDb();
    try {
      const target = await insertUsers(fixture.db, "ragtarget", "Rag Target",);
      const otherId = await insertUsers(fixture.db, "ragother", "Rag Other",);
      const seedDoc = async (scope: { scope_user_id?: string; scope_world_id?: string },) => {
        const docId = crypto.randomUUID();
        await fixture.db.insertInto("rag_documents",).values({
          id: docId,
          source_kind: "manual",
          source_id: `doc-${docId}`,
          content_hash: "h",
          status: "ready",
          ...scope,
          created_at: Date.now(),
          updated_at: Date.now(),
        },).execute();

        return docId;
      };

      const ownDoc = await seedDoc({ scope_user_id: target, },);
      const otherDoc = await seedDoc({ scope_user_id: otherId, },);
      const worldDoc = await seedDoc({ scope_world_id: "some-world", },);

      const res = await makeApp(fixture.db,).handle(
        new Request(`http://localhost/api/users/${target}`, { method: "DELETE", },),
      );

      expect(res.status,).toBe(204,);

      const remaining = await fixture.db.selectFrom("rag_documents",).select("id",).execute();
      const ids = remaining.map((r,) => r.id);
      expect(ids,).not.toContain(ownDoc,);
      expect(ids,).toContain(otherDoc,);
      expect(ids,).toContain(worldDoc,);
    } finally {
      await destroyTestDb(fixture,);
    }
  });
});
