import { describe, expect, test, } from "bun:test";

import { normalizeJoinableChats, } from "./location-joinable";

describe("normalizeJoinableChats", () => {
  test("normalizes a bare array and defaults missing fields", () => {
    expect(
      normalizeJoinableChats([
        { chatId: "c1", chatName: "Hall", participantCount: 3, lastActiveAt: "2026-12-01T00:00:00Z", },
        { chatId: "c2", chatName: "Yard", },
      ],),
    ).toEqual([
      { chatId: "c1", chatName: "Hall", participantCount: 3, lastActiveAt: "2026-12-01T00:00:00Z", },
      { chatId: "c2", chatName: "Yard", participantCount: 0, lastActiveAt: null, },
    ],);
  });

  test("unwraps the data envelope", () => {
    expect(normalizeJoinableChats({ data: [{ chatId: "c3", chatName: "Inn", },], },),).toEqual([
      { chatId: "c3", chatName: "Inn", participantCount: 0, lastActiveAt: null, },
    ],);
  });

  test("degrades non-array payloads to empty", () => {
    expect(normalizeJoinableChats({},),).toEqual([],);
    expect(normalizeJoinableChats(null,),).toEqual([],);
  });
});
