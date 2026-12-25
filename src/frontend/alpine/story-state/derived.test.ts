// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { mapParticipants, parseQuestBanners, summarizeTurns, } from "./derived";
import type { ParticipantRow, } from "./derived";
import type { StoryTurnRow, } from "./types";

/** Build a minimal turn row with explicit overrides. */
function turn(overrides: Partial<StoryTurnRow> = {},): StoryTurnRow {
  return {
    id: "turn-1",
    turn_number: 1,
    parent_message_id: null,
    actor_id: null,
    prompt_sent: "prompt-1",
    quality_score: null,
    status: "done",
    quest_progress: "[]",
    ...overrides,
  };
}

describe("parseQuestBanners", () => {
  test("returns [] for malformed JSON, non-array JSON, and empty arrays", () => {
    for (const raw of ["", "{not json", "{}", "null", "42", '"a string"', "true", "[]",]) {
      expect(parseQuestBanners(raw,),).toEqual([],);
    }
  });

  test("skips entries with non-numeric or missing progress and null entries", () => {
    const raw = JSON.stringify([
      null,
      {},
      { quest_name: "Missing", progress: "50", },
      { quest_name: "Null progress", progress: null, },
      { quest_name: "Kept", progress: 0, },
      { questName: "Also kept", progress: 75, },
    ],);

    expect(parseQuestBanners(raw,),).toEqual([
      { questName: "Kept", progress: 0, },
      { questName: "Also kept", progress: 75, },
    ],);
  });

  test("prefers quest_name over questName and falls back to Quest", () => {
    const raw = JSON.stringify([
      { quest_name: "Primary", questName: "Secondary", progress: 10, },
      { quest_name: 123, questName: "Secondary", progress: 20, },
      { progress: 30, },
    ],);

    expect(parseQuestBanners(raw,),).toEqual([
      { questName: "Primary", progress: 10, },
      { questName: "Secondary", progress: 20, },
      { questName: "Quest", progress: 30, },
    ],);
  });

  test("rounds numeric progress to the nearest integer", () => {
    const raw = JSON.stringify([
      { quest_name: "Down", progress: 12.4, },
      { quest_name: "Up", progress: 12.6, },
      { quest_name: "Half", progress: 12.5, },
    ],);

    expect(parseQuestBanners(raw,),).toEqual([
      { questName: "Down", progress: 12, },
      { questName: "Up", progress: 13, },
      { questName: "Half", progress: 13, },
    ],);
  });
});

describe("summarizeTurns", () => {
  test("returns an empty default for no turns", () => {
    expect(summarizeTurns([],),).toEqual({
      turnMeta: {},
      turnNumber: null,
      promptSent: null,
      running: false,
      banners: [],
    },);
  });

  test("indexes meta by parent_message_id and ignores turns without one", () => {
    const summary = summarizeTurns([
      turn({
        id: "t1",
        turn_number: 1,
        parent_message_id: "msg-1",
        prompt_sent: "first",
        quality_score: 80,
        status: "done",
      },),
      turn({
        id: "t2",
        turn_number: 2,
        parent_message_id: "msg-2",
        prompt_sent: "",
        quality_score: null,
        status: "pending",
      },),
      turn({ id: "t3", turn_number: 3, parent_message_id: null, prompt_sent: "orphan", },),
    ],);

    expect(summary.turnMeta,).toEqual({
      "msg-1": { turnNumber: 1, qualityScore: 80, promptSent: "first", status: "done", },
      "msg-2": { turnNumber: 2, qualityScore: null, promptSent: "", status: "pending", },
    },);

    expect(Object.keys(summary.turnMeta,),).toEqual(["msg-1", "msg-2",],);
  });

  test("selects the highest turn_number as latest regardless of input order", () => {
    const summary = summarizeTurns([
      turn({
        id: "t9",
        turn_number: 9,
        parent_message_id: "msg-9",
        prompt_sent: "ninth",
        status: "done",
        quest_progress: '[{"quest_name": "Late", "progress": 66.4}]',
      },),
      turn({
        id: "t3",
        turn_number: 3,
        parent_message_id: "msg-3",
        prompt_sent: "third",
        status: "in_progress",
        quest_progress: '[{"quest_name": "Early", "progress": 10}]',
      },),
    ],);

    expect(summary.turnNumber,).toBe(9,);
    expect(summary.promptSent,).toBe("ninth",);
    expect(summary.running,).toBe(false,);
    expect(summary.banners,).toEqual([{ questName: "Late", progress: 66, },],);
    expect(summary.turnMeta["msg-3"]?.turnNumber,).toBe(3,);
    expect(summary.turnMeta["msg-9"]?.status,).toBe("done",);
  });

  test("marks running for pending and in_progress, not for completed statuses", () => {
    for (const status of ["pending", "in_progress",]) {
      expect(summarizeTurns([turn({ status, },),],).running,).toBe(true,);
    }

    for (const status of ["done", "completed", "failed", "",]) {
      expect(summarizeTurns([turn({ status, },),],).running,).toBe(false,);
    }
  });

  test("null prompt_sent on the latest turn yields null promptSent", () => {
    expect(summarizeTurns([turn({ prompt_sent: "", },),],).promptSent,).toBe("",);
    expect(summarizeTurns([turn({ prompt_sent: null as unknown as string, },),],).promptSent,).toBeNull();
  });
});

describe("mapParticipants", () => {
  test("maps display_name/name, actor_type fallbacks, roles, active flag and order", () => {
    const rows: ParticipantRow[] = [
      { actor_id: "a1", name: "Alice", display_name: "Lady Alice", actor_type: "assistant", },
      { actor_id: "a2", name: "Bob", },
      { actor_id: "a3", name: "Carol", display_name: "", actor_type: "character", },
    ];

    expect(mapParticipants(rows,),).toEqual({
      actors: [
        { id: "a1", name: "Lady Alice", type: "assistant", role: "gm", isActive: true, order: 0, },
        { id: "a2", name: "Bob", type: "character", role: "player", isActive: false, order: 1, },
        { id: "a3", name: "", type: "character", role: "player", isActive: false, order: 2, },
      ],
      nextActorName: "Lady Alice",
    },);
  });

  test("returns empty actors and null nextActorName for no participants", () => {
    expect(mapParticipants([],),).toEqual({ actors: [], nextActorName: null, },);
  });

  test("uses raw name for nextActorName when display_name is absent", () => {
    const result = mapParticipants([{ actor_id: "a1", name: "Solo", },],);
    expect(result.nextActorName,).toBe("Solo",);
    expect(result.actors[0]?.isActive,).toBe(true,);
  });
});
