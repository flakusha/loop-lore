// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Embedding backfill selection (CM-embedding-writer): only committed memories
 * without a stored vector are indexed, oldest first, bounded by the limit.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { createTestDb, } from "../test-utils/create-test-db";
import {
  insertActorMemories,
  insertActors,
  insertMemoryEmbeddings,
  insertUsers,
} from "../test-utils/insert-helpers";
import { backfillMemoryEmbeddings, EMBED_BACKFILL_BATCH, selectUnindexedMemories, } from "./embeddings-backfill";

describe("selectUnindexedMemories", () => {
  let db: Kysely<DB>;
  let sqlite: { close: () => void };
  const actorId = crypto.randomUUID();

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
    await insertUsers(db, "embed-user", "Embed User",);
    await insertActors(db, "Speaker", { id: actorId, } as never,);
  },);

  afterAll(() => {
    sqlite.close();
  },);

  test("returns only committed memories without a vector, oldest first", async () => {
    const indexed = await insertActorMemories(db, actorId, "indexed memory", {
      created_at: "2025-01-01T00:00:00.000Z",
    },);

    await insertMemoryEmbeddings(db, new Uint8Array([1, 2, 3,],), 1, { memory_id: indexed, },);

    const newer = await insertActorMemories(db, actorId, "newer missing", {
      created_at: "2025-01-03T00:00:00.000Z",
    },);

    const older = await insertActorMemories(db, actorId, "older missing", {
      created_at: "2025-01-02T00:00:00.000Z",
    },);

    const pending = await insertActorMemories(db, actorId, "pending memory", {
      review_status: "pending",
      created_at: "2025-01-04T00:00:00.000Z",
    },);

    const ids = (await selectUnindexedMemories(db, 10,)).map((row,) => row.id);

    expect(ids,).toEqual([older, newer,],);
    expect(ids,).not.toContain(indexed,);
    expect(ids,).not.toContain(pending,);
    expect((await selectUnindexedMemories(db, 1,)).map((row,) => row.id),).toEqual([older,],);
  });

  test("backfill with a zero limit indexes nothing and reports zero counts", async () => {
    expect(EMBED_BACKFILL_BATCH,).toBe(50,);
    expect(await backfillMemoryEmbeddings(db, 0,),).toEqual({ embedded: 0, failed: 0, },);
  });
});
