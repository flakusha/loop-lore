// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { createLogger, } from "@loop-lore/core/logger";
import { describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import {
  type BulkDeleteOps,
  handleBulkDelete,
} from "./bulk-delete";

createLogger({ console: false, },);

const fakeTrx = {} as Kysely<DB>;
function fakeDatabase(trx: Kysely<DB>,): Kysely<DB> {
  return {
    isTransaction: false,
    transaction: () => ({ execute: (fn: (t: Kysely<DB>,) => Promise<unknown>,) => fn(trx,), }),
  } as unknown as Kysely<DB>;
}

const baseOps: BulkDeleteOps = {
  selectExistingIds: async (_trx, _worldId, chunk,) => chunk,
  deleteChunk: async (_trx, _worldId, chunk,) => BigInt(chunk.length,),
  deleteOneInTransaction: async () => true,
  failureContext: (id,) => ({ id, }),
};

describe("handleBulkDelete", () => {
  test("dedupes ids, preserves input order and reports missing ids", async () => {
    const deleted: string[][] = [];
    const ops: BulkDeleteOps = {
      ...baseOps,
      selectExistingIds: async (_trx, _worldId, chunk,) => chunk.filter((id,) => id !== "absent"),
      deleteChunk: async (_trx, _worldId, chunk,) => {
        deleted.push([...chunk,],);
        return BigInt(chunk.length,);
      },
    };

    const clean = await handleBulkDelete(
      fakeDatabase(fakeTrx,),
      "world-1",
      ["a", "b",],
      ops,
    );

    const cleanBody = await clean.json();
    expect(cleanBody.ok,).toBe(true,);
    expect(cleanBody.succeeded,).toEqual(["a", "b",],);
    expect(cleanBody.failed,).toEqual([],);

    const response = await handleBulkDelete(
      fakeDatabase(fakeTrx,),
      "world-1",
      ["a", "b", "a",],
      ops,
    );

    expect(response.status,).toBe(200,);
    const body = await response.json();
    expect(body.ok,).toBe(false,);
    expect(body.succeeded,).toEqual(["a", "b",],);
    expect(body.failed,).toEqual([{ id: "a", reason: "not found", },],);
    expect(deleted,).toEqual([["a", "b",], ["a", "b",],],);
  });

  test("falls back to per-id transactions on statement failure without leaking errors", async () => {
    const attempted: string[] = [];
    const ops: BulkDeleteOps = {
      ...baseOps,
      selectExistingIds: async () => {
        throw new Error("SQLITE_MAX_VARIABLE_NUMBER",);
      },
      deleteOneInTransaction: async (_db, _worldId, id,) => {
        attempted.push(id,);
        if (id === "boom") {
          throw new Error("secret internal sql error",);
        }

        return id !== "missing";
      },
    };

    const response = await handleBulkDelete(
      fakeDatabase(fakeTrx,),
      "world-1",
      ["boom", "ok", "missing", "ok",],
      ops,
    );

    const body = await response.json();
    expect(body.ok,).toBe(false,);
    expect(body.succeeded,).toEqual(["ok",],);
    expect(body.failed,).toEqual([
      { id: "boom", reason: "delete failed", },
      { id: "missing", reason: "not found", },
      { id: "ok", reason: "not found", },
    ],);

    expect(attempted,).toEqual(["boom", "ok", "missing",],);
    expect(JSON.stringify(body,),).not.toContain("secret internal sql error",);
  });

  test("reports a genuinely absent id as not found via the per-id fallback", async () => {
    const attempted: string[] = [];
    const ops: BulkDeleteOps = {
      ...baseOps,
      selectExistingIds: async (_trx, _worldId, chunk,) => chunk.filter((id,) => id !== "absent"),
      deleteOneInTransaction: async (_db, _worldId, id,) => {
        attempted.push(id,);

        return id !== "absent";
      },
    };

    const response = await handleBulkDelete(
      fakeDatabase(fakeTrx,),
      "world-1",
      ["a", "absent",],
      ops,
    );

    const body = await response.json();
    expect(body.ok,).toBe(false,);
    expect(body.succeeded,).toEqual(["a",],);
    expect(body.failed,).toEqual([{ id: "absent", reason: "not found", },],);
    expect(attempted,).toEqual(["a", "absent",],);
  });
});
