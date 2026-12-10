// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Bounds regression tests for the chat-config envelope (`ChatUpdateBody`):
 * quick-reply buttons and the autonomy override record.
 */
import { describe, expect, test, } from "bun:test";
import { Value, } from "@sinclair/typebox/value";
import { ChatUpdateBody, } from "./chat";

/**
 * Quick-reply rows: `count` rows of the given label and command lengths.
 * @param count
 * @param labelLength
 * @param commandLength
 */
function replies(
  count: number,
  labelLength = 1,
  commandLength = 1,
): { label: string; command: string }[] {
  return Array.from({ length: count, }, () => ({
    label: "l".repeat(labelLength,),
    command: "c".repeat(commandLength,),
  }),);
}

/**
 * @param count
 */
function keyed(count: number,): Record<string, unknown> {
  return Object.fromEntries(
    Array.from({ length: count, }, (_, i,) => [`k${i}`, true,],),
  );
}

describe("ChatUpdateBody.quickReplies bounds", () => {
  test("accepts quick replies at the count and text caps", () => {
    expect(Value.Check(ChatUpdateBody, { quickReplies: replies(200, 255, 5000,), },),).toBe(true,);
  });

  test("accepts the blank row the settings modal saves, and null to clear", () => {
    expect(Value.Check(ChatUpdateBody, { quickReplies: [{ label: "", command: "", },], },),).toBe(true,);
    expect(Value.Check(ChatUpdateBody, { quickReplies: null, },),).toBe(true,);
  });

  test("rejects more than 200 quick replies", () => {
    expect(Value.Check(ChatUpdateBody, { quickReplies: replies(201,), },),).toBe(false,);
  });

  test("rejects an oversized quick-reply label or command", () => {
    expect(Value.Check(ChatUpdateBody, { quickReplies: replies(1, 256,), },),).toBe(false,);
    expect(Value.Check(ChatUpdateBody, { quickReplies: replies(1, 1, 5001,), },),).toBe(false,);
  });

  test("rejects a non-string label or a missing command", () => {
    expect(Value.Check(ChatUpdateBody, { quickReplies: [{ label: 1, command: "c", },], },),).toBe(false,);
    expect(Value.Check(ChatUpdateBody, { quickReplies: [{ label: "l", },], },),).toBe(false,);
  });
});

describe("ChatUpdateBody.autonomyConfig bounds", () => {
  test("accepts autonomyConfig at the 256-property cap", () => {
    expect(Value.Check(ChatUpdateBody, { autonomyConfig: keyed(256,), },),).toBe(true,);
  });

  test("rejects autonomyConfig above the property cap", () => {
    expect(Value.Check(ChatUpdateBody, { autonomyConfig: keyed(257,), },),).toBe(false,);
  });

  test("rejects a non-object autonomyConfig", () => {
    expect(Value.Check(ChatUpdateBody, { autonomyConfig: [], },),).toBe(false,);
    expect(Value.Check(ChatUpdateBody, { autonomyConfig: "{}", },),).toBe(false,);
    expect(Value.Check(ChatUpdateBody, { autonomyConfig: null, },),).toBe(false,);
  });
});
