// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Local slash-command catalog: no duplicate names. */
import { describe, expect, it, } from "bun:test";
import { CLIENT_COMMANDS, } from "./client-command-list";

describe("CLIENT_COMMANDS", () => {
  it("includes each lane once without duplicate names", () => {
    const names = CLIENT_COMMANDS.map((cmd,) => cmd.name);
    for (const name of ["turn", "inspect", "quest", "professions", "regen",]) {
      expect(names,).toContain(name,);
    }

    expect(new Set(names,).size,).toBe(names.length,);
  });
});
