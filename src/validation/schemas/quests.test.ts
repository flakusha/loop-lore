// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { Value, } from "@sinclair/typebox/value";
import { QuestUpdateBody, } from "./quests";

describe("QuestUpdateBody", () => {
  test("accepts handler-read fields and nullable clears", () => {
    expect(
      Value.Check(QuestUpdateBody, {
        name: "Renamed",
        description: null,
        priority: 9,
        deadline: "2027-02-01T00:00:00.000Z",
        rewards: { xp: 100, items: [{ itemId: "gem", quantity: 2, },], },
      },),
    ).toBe(true,);

    expect(Value.Check(QuestUpdateBody, {},),).toBe(true,);
  });

  test("rejects malformed field types", () => {
    expect(Value.Check(QuestUpdateBody, { priority: "high", },),).toBe(false,);
    expect(Value.Check(QuestUpdateBody, { priority: 1.5, },),).toBe(false,);
    expect(Value.Check(QuestUpdateBody, { deadline: 123, },),).toBe(false,);
    expect(Value.Check(QuestUpdateBody, { rewards: ["xp",], },),).toBe(false,);
    expect(Value.Check(QuestUpdateBody, { rewards: "xp", },),).toBe(false,);
    expect(Value.Check(QuestUpdateBody, { description: 42, },),).toBe(false,);
  });
});
