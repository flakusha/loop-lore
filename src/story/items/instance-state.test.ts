// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for story/items/instance-state.ts — the shared property encoder.
 */
import { describe, expect, test, } from "bun:test";
import { encodeProperties, } from "./instance-state";

describe("encodeProperties", () => {
  test("encodes a properties object as JSON", () => {
    expect(encodeProperties({ spawn: "night", count: 2, },),).toBe(
      JSON.stringify({ spawn: "night", count: 2, },),
    );
  });

  test("falls back to an empty object when the value cannot be stringified", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;

    expect(encodeProperties(cyclic,),).toBe("{}",);
  });
});
