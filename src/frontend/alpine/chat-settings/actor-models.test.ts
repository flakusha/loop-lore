// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import type { GmConfig, } from "../types";
import { actorModelActions, } from "./actor-models";

interface Participant {
  actor_id: string;
  display_name?: string;
  name?: string;
}

interface ActorModelHost {
  _chatParticipants: Participant[];
  _actorModels: Record<string, { model: string; provider: string }>;
  loadActorModels(config: GmConfig,): void;
  readonly _actorModelRows: {
    actor_id: string;
    label: string;
    slot: { model: string; provider: string };
  }[];
}

function makeHost(participants: Participant[],): ActorModelHost {
  const host = Object.create(actorModelActions,) as ActorModelHost;
  host._chatParticipants = participants;
  host._actorModels = {};
  return host;
}

describe("actorModelActions.loadActorModels", () => {
  it("keeps per-participant overrides and creates blank slots for the rest", () => {
    const host = makeHost([
      { actor_id: "a1", display_name: "Alice", name: "alice", },
      { actor_id: "b2", display_name: "Bob", name: "bob", },
    ],);

    host.loadActorModels({
      actorModels: {
        a1: { model: "gpt-x", provider: "openai", },
        ghost: { model: "unused", provider: "unused", },
      },
    },);

    expect(host._actorModels,).toEqual({
      a1: { model: "gpt-x", provider: "openai", },
      b2: { model: "", provider: "", },
    },);
  });

  it("drops stale slots from the previous load", () => {
    const host = makeHost([{ actor_id: "a1", display_name: "Alice", name: "alice", },],);
    host._actorModels = { stale: { model: "old", provider: "old", }, };

    host.loadActorModels({},);

    expect(Object.keys(host._actorModels,),).toEqual(["a1",],);
    expect(host._actorModels.a1,).toEqual({ model: "", provider: "", },);
  });
});

describe("actorModelActions._actorModelRows", () => {
  it("pairs participants in order with labels, falling back from display_name to name", () => {
    const host = makeHost([
      { actor_id: "a1", display_name: "Alice", name: "alice", },
      { actor_id: "b2", display_name: "", name: "bob", },
    ],);

    const rows = host._actorModelRows;

    expect(rows,).toEqual([
      { actor_id: "a1", label: "Alice", slot: { model: "", provider: "", }, },
      { actor_id: "b2", label: "bob", slot: { model: "", provider: "", }, },
    ],);

    expect(host._actorModels,).toEqual({
      a1: { model: "", provider: "", },
      b2: { model: "", provider: "", },
    },);
  });

  it("reuses existing slots so edits to a row write through to state", () => {
    const host = makeHost([{ actor_id: "a1", display_name: "Alice", name: "alice", },],);
    host._actorModels = { a1: { model: "m1", provider: "p1", }, };

    const rows = host._actorModelRows;
    rows[0]!.slot.model = "m2";
    rows[0]!.slot.provider = "p2";

    expect(rows[0]!.slot,).toBe(host._actorModels.a1!,);
    expect(host._actorModels.a1,).toEqual({ model: "m2", provider: "p2", },);
  });
});
