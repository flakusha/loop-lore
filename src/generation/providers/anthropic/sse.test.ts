// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import { parseAnthropicEvent, } from "./sse";

describe("parseAnthropicEvent", () => {
  test("parses a valid event/data pair into a typed frame", () => {
    const frame = parseAnthropicEvent("event: message_stop", 'data: {"type":"message_stop"}',);
    expect(frame,).toEqual({ event: "message_stop", data: { type: "message_stop", }, },);
  });

  test("trims whitespace around the event name and payload", () => {
    const frame = parseAnthropicEvent(
      "event:   content_block_delta  ",
      'data:   {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"hi"}}  ',
    );

    expect(frame?.event,).toBe("content_block_delta",);
    expect(frame?.data,).toEqual({
      type: "content_block_delta",
      index: 1,
      delta: { type: "text_delta", text: "hi", },
    },);
  });

  test("an empty event name is not a frame", () => {
    expect(parseAnthropicEvent("event:", 'data: {"type":"message_stop"}',),).toBeNull();
    expect(parseAnthropicEvent("event:   ", 'data: {"type":"message_stop"}',),).toBeNull();
  });

  test("malformed or empty JSON payloads are not frames", () => {
    expect(parseAnthropicEvent("event: message_stop", "data: {not json",),).toBeNull();
    expect(parseAnthropicEvent("event: message_stop", "data:",),).toBeNull();
    expect(parseAnthropicEvent("event: ping", 'data: {"type":"ping",}',),).toBeNull();
  });

  test("the event name comes from the event line, not the payload type tag", () => {
    const frame = parseAnthropicEvent(
      "event: message_start",
      'data: {"type":"message_start","message":{"usage":{"input_tokens":42}}}',
    );

    expect(frame?.event,).toBe("message_start",);
    expect(frame?.data.type,).toBe("message_start",);
  });
});
