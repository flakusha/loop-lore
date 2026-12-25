// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Timestamp normalization: source instants are read, file order is preserved.
 */
import { describe, expect, test, } from "bun:test";
import { MessageRole, MessageVisibility, } from "../../db/enums";
import { finalizeMessages, parseTimestamp, type PendingMessage, } from "./timestamps";

function pending(timestamp: unknown,): PendingMessage {
  return {
    role: MessageRole.User,
    speaker: "Ada",
    isUser: true,
    content: "turn",
    timestamp,
    visibility: MessageVisibility.Visible,
  };
}

describe("parseTimestamp", () => {
  test("reads epoch seconds and milliseconds", () => {
    expect(parseTimestamp(1704164645,),).toBe(1704164645000,);
    expect(parseTimestamp(1704164645000,),).toBe(1704164645000,);
  });

  test("pins zone-less SQLite timestamps to UTC", () => {
    expect(parseTimestamp("2024-01-02 03:04:05",),).toBe(Date.UTC(2024, 0, 2, 3, 4, 5,),);
  });

  test("returns null for unparseable values", () => {
    expect(parseTimestamp("not a date",),).toBeNull();
    expect(parseTimestamp(null,),).toBeNull();
    expect(parseTimestamp(Number.NaN,),).toBeNull();
  });
});

describe("finalizeMessages", () => {
  test("nudges repeated and out-of-order timestamps one second forward", () => {
    const [first, second, third,] = finalizeMessages([
      pending("2024-01-02 03:04:05",),
      pending("2024-01-02 03:04:05",),
      pending("2023-12-31 00:00:00",),
    ],);

    expect(first!.createdAt,).toBe("2024-01-02 03:04:05",);
    expect(second!.createdAt,).toBe("2024-01-02 03:04:06",);
    expect(third!.createdAt,).toBe("2024-01-02 03:04:07",);
  });

  test("fills a missing timestamp after its predecessor", () => {
    const [, second,] = finalizeMessages([pending("2024-01-02 03:04:05",), pending(undefined,),],);
    expect(second!.createdAt,).toBe("2024-01-02 03:04:06",);
  });
});
