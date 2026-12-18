// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { hashText, } from "./hash";

describe("hashText", () => {
  test("is a stable 64-character hex digest", () => {
    const digest = hashText("hello",);
    expect(digest,).toBe(hashText("hello",),);
    expect(digest,).toMatch(/^[0-9a-f]{64}$/u,);
  });

  test("separates different content", () => {
    expect(hashText("hello",),).not.toBe(hashText("hello ",),);
  });

  test("hashes unicode by its UTF-8 bytes", () => {
    expect(hashText("café",),).not.toBe(hashText("cafe",),);
  });
});
