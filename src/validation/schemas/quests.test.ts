// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { Value, } from "@sinclair/typebox/value";
import { QuestCreateBody, } from "./story";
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

  test("accepts giver/assignee clears, target, and narrative hooks", () => {
    expect(
      Value.Check(QuestUpdateBody, {
        target: 12,
        giverActorId: "actor-1",
        assigneeActorId: null,
        rewards: null,
        narrativeHooks: [{ progress: 5, narrative: "Halfway there", },],
      },),
    ).toBe(true,);
  });

  test("rejects malformed field types", () => {
    expect(Value.Check(QuestUpdateBody, { priority: "high", },),).toBe(false,);
    expect(Value.Check(QuestUpdateBody, { priority: 1.5, },),).toBe(false,);
    expect(Value.Check(QuestUpdateBody, { deadline: 123, },),).toBe(false,);
    expect(Value.Check(QuestUpdateBody, { rewards: ["xp",], },),).toBe(false,);
    expect(Value.Check(QuestUpdateBody, { rewards: "xp", },),).toBe(false,);
    expect(Value.Check(QuestUpdateBody, { description: 42, },),).toBe(false,);
    expect(Value.Check(QuestUpdateBody, { target: 0, },),).toBe(false,);
    expect(Value.Check(QuestUpdateBody, { giverActorId: 5, },),).toBe(false,);
    expect(
      Value.Check(QuestUpdateBody, { narrativeHooks: [{ progress: -1, narrative: "x", },], },),
    ).toBe(false,);
  });
});

describe("QuestCreateBody", () => {
  test("accepts the full create form fields", () => {
    expect(
      Value.Check(QuestCreateBody, {
        name: "Rescue the bard",
        type: "rescue",
        category: "side",
        description: "desc",
        priority: 4,
        target: 6,
        deadline: "2027-02-01",
        rewards: { xp: 50, items: [{ itemId: "gem", quantity: 1, },], },
        narrativeHooks: [{ progress: 3, narrative: "Find the cave", },],
        giverActorId: "giver",
        assigneeActorId: "hero",
      },),
    ).toBe(true,);
  });

  test("rejects malformed narrative hooks and target", () => {
    expect(Value.Check(QuestCreateBody, { name: "Q", narrativeHooks: [{ progress: 1, },], },),).toBe(false,);
    expect(Value.Check(QuestCreateBody, { name: "Q", target: -2, },),).toBe(false,);
  });
});
