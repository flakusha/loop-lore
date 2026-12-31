// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Local slash-command catalog: no duplicate command names across lanes. */
import { describe, expect, it, } from "bun:test";
import { CLIENT_COMMANDS, } from "./command-catalog";

describe("CLIENT_COMMANDS", () => {
  it("includes each lane once with no duplicate names", () => {
    const names = CLIENT_COMMANDS.map((cmd,) => cmd.name);
    expect(new Set(names,).size,).toBe(names.length,);
    for (const name of ["video", "mem", "archive", "unarchive", "export",]) {
      expect(names,).toContain(name,);
    }
  });
});
