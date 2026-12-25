/**
 * Tests for nsfw/moderation-service/flags-views.ts — pure projections and
 * queue/description limits (no DB, no I/O).
 */
import { describe, expect, test, } from "bun:test";
import {
  checkDescriptionLength,
  mapFlag,
} from "./flags-views";

/** A fully-populated storage row as returned from the `content_flags` table. */
const ROW = {
  id: "flag-1",
  reporter_id: "user-9",
  content_type: "message",
  content_id: "msg-42",
  chat_id: "chat-7",
  world_id: "world-3",
  flag_reason: "underage",
  description: "suspicious roleplay request",
  status: "pending",
  resolution: null,
  resolved_by: null,
  resolved_at: null,
  created_at: "2026-12-25T00:00:00.000Z",
};

describe("mapFlag — snake_case row → ContentFlag view", () => {
  test("maps every snake_case column onto its camelCase field", () => {
    expect(mapFlag(ROW,),).toEqual({
      id: "flag-1",
      reporterId: "user-9",
      contentType: "message",
      contentId: "msg-42",
      chatId: "chat-7",
      worldId: "world-3",
      flagReason: "underage",
      description: "suspicious roleplay request",
      status: "pending",
      resolution: null,
      resolvedBy: null,
      resolvedAt: null,
      createdAt: "2026-12-25T00:00:00.000Z",
    },);
  });

  test("maps a resolved row's nullable fields verbatim", () => {
    const resolved = mapFlag({
      ...ROW,
      status: "resolved",
      resolution: "removed",
      resolved_by: "mod-1",
      resolved_at: "2026-12-25T01:00:00.000Z",
    },);

    expect(resolved.resolution,).toBe("removed",);
    expect(resolved.resolvedBy,).toBe("mod-1",);
    expect(resolved.resolvedAt,).toBe("2026-12-25T01:00:00.000Z",);
  });

  test("keeps null chat/world ids as null instead of coercing", () => {
    const row = mapFlag({ ...ROW, chat_id: null, world_id: null, },);
    expect(row.chatId,).toBeNull();
    expect(row.worldId,).toBeNull();
  });
});

describe("checkDescriptionLength — flag description cap", () => {
  test("accepts null, undefined, empty, and at-cap descriptions", () => {
    expect(() => checkDescriptionLength(null,)).not.toThrow();
    expect(() => checkDescriptionLength(undefined,)).not.toThrow();
    expect(() => checkDescriptionLength("",)).not.toThrow();
    expect(() => checkDescriptionLength("d".repeat(1000,),)).not.toThrow();
  });

  test("throws past the 1000-char cap with both counts in the message", () => {
    let thrown: unknown;
    try {
      checkDescriptionLength("d".repeat(1001,),);
    } catch (error) {
      thrown = error;
    }

    expect(thrown,).toBeInstanceOf(Error,);
    expect((thrown as Error).message,).toContain("1001 > 1000",);
  });
});
