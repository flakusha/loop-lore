// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Regression test: the chat delete cascade must be awaited INSIDE the
 * transaction callback.
 *
 * The un-awaited form (fire-and-forget child deletes) lets the transaction
 * commit while earlier statements are still pending, which on an async
 * driver leaves child rows behind. The synchronous bun:sqlite driver cannot
 * show that, so the contract is pinned against a recording transaction stub:
 * every issued statement must have settled by the time `deleteChat` resolves.
 *
 * Deterministic: statement promises settle after a fixed number of microtask
 * ticks (no timers, no wall clock), and earlier statements settle LATER than
 * the final one, so awaiting only the last statement is observable.
 */
import { describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../../db/schema";
import { deleteChat, } from "./delete";

interface StubBuilder {
  where: (...args: unknown[]) => StubBuilder;
  select: (...args: unknown[]) => StubBuilder;
  set: (...args: unknown[]) => StubBuilder;
  execute: () => Promise<void>;
}

describe("deleteChat — cascade awaited inside the transaction", () => {
  test("every child statement settles before deleteChat resolves", async () => {
    let issued = 0;
    let settled = 0;
    let settledAtResolve = -1;

    function makeBuilder(): StubBuilder {
      const builder: StubBuilder = {
        where: () => builder,
        select: () => builder,
        set: () => builder,
        execute: () => {
          const ticks = 60 - issued;
          issued++;
          return (async () => {
            for (let i = 0; i < ticks; i++) { await Promise.resolve(); }
            settled++;
          })();
        },
      };

      return builder;
    }

    const trx = {
      deleteFrom: makeBuilder,
      updateTable: makeBuilder,
      selectFrom: makeBuilder,
    };

    const database = {
      transaction: () => ({
        execute: (cb: (t: typeof trx,) => unknown,) => Promise.resolve(cb(trx,),),
      }),
    } as unknown as Kysely<DB>;

    await deleteChat(database, "chat-1",).then(() => {
      settledAtResolve = settled;
    },);

    expect(issued,).toBeGreaterThan(1,);
    expect(settledAtResolve,).toBe(issued,);
  });
});
