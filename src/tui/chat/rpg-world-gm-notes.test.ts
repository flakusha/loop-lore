// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Naming assertions for the extracted /gm-notes dispatcher module. */
import { describe, expect, it, } from "bun:test";
import { dispatchGmNotesCommand, } from "./rpg-world-gm-notes";

describe("rpg-world-gm-notes exports", () => {
  it("exposes the moved gm-notes dispatcher", () => {
    expect(typeof dispatchGmNotesCommand,).toBe("function",);
  });

  it("declines verbs outside gm-notes", async () => {
    expect(await dispatchGmNotesCommand({} as never, [], "recipes",),).toBe(false,);
  });
});
