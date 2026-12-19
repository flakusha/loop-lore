// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { expect, test, } from "bun:test";
import { harnessActionHandlers, } from "./harness";

test("harness-open navigates to the admin harness tab by default", () => {
  const assigned: string[] = [];
  const original = (globalThis as Record<string, unknown>).window;
  (globalThis as Record<string, unknown>).window = {
    location: { assign: (url: string,) => assigned.push(url,), },
  };

  try {
    harnessActionHandlers["harness-open"]!({} as never, null, "chat-1",);
    harnessActionHandlers["harness-open"]!({} as never, { tab: "harnessQueue", }, "chat-1",);
    harnessActionHandlers["harness-open"]!({} as never, { tab: "bogus", }, "chat-1",);
  } finally {
    (globalThis as Record<string, unknown>).window = original;
  }

  expect(assigned,).toEqual(["/views/admin#harness", "/views/admin#harnessQueue", "/views/admin#harness",],);
});

test("review-entity is a display-only no-op that does not throw", () => {
  expect(() => harnessActionHandlers["review-entity"]!({} as never, { id: "e1", }, "chat-1",)).not.toThrow();
});
