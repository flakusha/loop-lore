// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * `enrichListRows` is OPT-IN: an EntityConfig without the hook must answer
 * with exactly the same rows it always did (no enrichment query, no extra
 * field), and a config WITH the hook gets its rows enriched in place.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActorItems, insertActors, insertUsers, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { listRoutes, } from "./list";
import type { EntityConfig, } from "./types";

describe("entity list enrichListRows opt-in", () => {
  let db: Kysely<DB>;
  let actorId: string;
  let ownerId: string;
  let rowId: string;

  beforeAll(async () => {
    ({ db, } = await createTestDb());
    ownerId = uid();
    await insertUsers(db, `u-${ownerId}`, "Carrier Owner", { id: ownerId, } as never,);
    actorId = uid();
    await insertActors(db, "Carrier", { id: actorId, user_id: ownerId, } as never,);
    rowId = await insertActorItems(db, actorId, "Plain Rope", "misc",);
  },);

  afterAll(async () => {
    await db?.destroy();
  },);

  const baseConfig = {
    parentPrefix: "actors",
    parentParam: "actorId",
    entityPath: "items",
    entityName: "Item",
    tableName: "actor_items",
    parentFk: "actor_id",
    ownershipTable: "actors",
    ownershipFkColumn: "user_id",
    orderBy: [{ column: "sort_order", dir: "asc" as const, },],
    fieldMappings: {},
  };

  function app(config: EntityConfig,): Elysia {
    return new Elysia({ name: `enrich-list-${Math.random().toString(36,).slice(2,)}`, },)
      .derive(() => ({ userId: ownerId, userRole: null, }))
      .use(listRoutes(config, { database: db, config: {} as Config, },),) as unknown as Elysia;
  }

  async function listRows(config: EntityConfig,): Promise<Record<string, unknown>[]> {
    const res = await app(config,).handle(
      new Request(`http://localhost/api/actors/${actorId}/items`,),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { data: Record<string, unknown>[] };
    return body.data;
  }

  test("an entity WITHOUT enrichListRows gets no extra query or field", async () => {
    const rows = await listRows(baseConfig as EntityConfig,);
    expect(rows,).toHaveLength(1,);
    expect(rows[0]!.id,).toBe(rowId,);
    expect("imageUrl" in rows[0]!,).toBe(false,);
  });

  test("an entity WITH enrichListRows has its rows enriched in place", async () => {
    let enriched = 0;
    const enrich = async (_database: unknown, rows: Record<string, unknown>[],): Promise<void> => {
      enriched = rows.length;
      for (const row of rows) { row.enriched = true; }
    };

    const rows = await listRows({ ...baseConfig, enrichListRows: enrich, } as EntityConfig,);
    expect(enriched,).toBe(1,);
    expect(rows[0]!.enriched,).toBe(true,);
  });
});
