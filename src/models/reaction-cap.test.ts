// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { antiGamingMeta, cappedReactions, groupPositiveReactions, userMessageCounts, } from "./reaction-cap";

/** Dynamic per-account counts, as the aggregation produces them. */
const counts = (entries: Record<string, number>,): Map<string, number> => new Map(Object.entries(entries,),);

describe("reaction cap", () => {
  test("a single dominant reactor is capped at half the counted evidence", () => {
    const tally = cappedReactions(counts({ heavy: 9, light: 1, },),);
    expect(tally.reacted,).toBe(2,);
    expect(tally.maxShare,).toBe(0.5,);
  });

  test("two balanced reactors are uncapped", () => {
    expect(cappedReactions(counts({ a: 5, b: 5, },),),).toEqual({ reacted: 10, distinct: 2, maxShare: 0.5, },);
  });

  test("redistribution iterates down until the largest share fits", () => {
    const tally = cappedReactions(counts({ a: 8, b: 2, },),);
    expect(tally.reacted,).toBe(4,);
    expect(tally.maxShare,).toBe(0.5,);
  });

  test("zero-message denominator stays zero", () => {
    expect(cappedReactions(new Map(),),).toEqual({ reacted: 0, distinct: 0, maxShare: 0, },);
  });

  test("one account never promotes alone", () => {
    const tally = cappedReactions(counts({ solo: 10, },),);
    expect(antiGamingMeta(tally, true,).published,).toBe(false,);
    expect(antiGamingMeta(cappedReactions(counts({ a: 1, b: 1, },),), true,).published,).toBe(true,);
  });

  test("grouping keys by subject then account", () => {
    const grouped = groupPositiveReactions([
      { provider: "p", model_id: "m", message_id: "1", user_id: "u1", },
      { provider: "p", model_id: "m", message_id: "2", user_id: "u1", },
      { provider: "p", model_id: "m", message_id: "2", user_id: "u2", },
      { provider: null, model_id: "m", message_id: "3", user_id: "u3", },
    ],);

    expect([...userMessageCounts(grouped.get("p|m",),),],).toEqual([["u1", 2,], ["u2", 1,],],);
    expect(grouped.size,).toBe(1,);
  });
});
