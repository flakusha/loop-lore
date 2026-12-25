// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import { resolveActorIdFromEvents, } from "./resolve-actor-from-events";

describe("resolveActorIdFromEvents", () => {
  test("returns the first non-empty actorId in event order", () => {
    const events = [
      { eventType: "mood", data: { actorId: "actor-1", }, },
      { eventType: "emotion", data: { actorId: "actor-2", }, },
    ];

    expect(resolveActorIdFromEvents(events,),).toBe("actor-1",);
  });

  test("skips events without data, with an empty actorId, or with a non-string actorId", () => {
    const events = [
      { eventType: "tick", },
      { eventType: "mood", data: {}, },
      { eventType: "mood", data: { actorId: "", }, },
      { eventType: "mood", data: { actorId: 42, }, },
      { eventType: "mood", data: { actorId: "actor-9", }, },
    ];

    expect(resolveActorIdFromEvents(events,),).toBe("actor-9",);
  });

  test("any event type may supply the actorId", () => {
    expect(resolveActorIdFromEvents([{ eventType: "custom-hook", data: { actorId: "actor-x", }, },],),).toBe(
      "actor-x",
    );
  });

  test("returns undefined when no event carries a usable actorId", () => {
    expect(resolveActorIdFromEvents([],),).toBeUndefined();
    expect(resolveActorIdFromEvents([{ eventType: "mood", data: { actorId: "", }, },],),).toBeUndefined();
  });
});
