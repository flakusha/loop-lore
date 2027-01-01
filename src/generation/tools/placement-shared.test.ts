// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { resolveApprovedPlacementTarget, } from "./placement-shared";

function fakeDb() {
  const q = {
    select() {
      return q;
    },
    where() {
      return q;
    },
    executeTakeFirst() {
      return Promise.resolve(undefined,);
    },
  };

  return {
    selectFrom() {
      return q;
    },
  } as never;
}

describe("resolveApprovedPlacementTarget", () => {
  test("returns tool error when world cannot be resolved", async () => {
    const res = await resolveApprovedPlacementTarget(
      { db: fakeDb(), chatId: undefined, actorId: "actor-1", } as never,
      "sword",
      "placed",
    );

    expect(res.ok,).toBe(false,);
    if (!res.ok) {
      expect(res.result.isError,).toBe(true,);
      expect(res.result.content,).toContain("No owning user",);
    }
  });
});
