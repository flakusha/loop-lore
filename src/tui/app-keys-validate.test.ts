// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import { applyTuiKeymapOverrides, keymapOverrideFor, } from "./app-keys-validate";

afterEach(() => {
  applyTuiKeymapOverrides(undefined, ["quit", "help",],);
},);

describe("TUI keymap overrides", () => {
  test("applyTuiKeymapOverrides keeps valid keys and ignores unknown actions", () => {
    applyTuiKeymapOverrides({ quit: "x", bogus: "y", }, ["quit", "help",],);
    expect(keymapOverrideFor("quit",),).toBe("x",);
    expect(keymapOverrideFor("help",),).toBeUndefined();
    expect(keymapOverrideFor("bogus",),).toBeUndefined();
  });

  test("last key wins on duplicate bindings and undefined clears all overrides", () => {
    applyTuiKeymapOverrides({ quit: "x", help: "x", }, ["quit", "help",],);
    expect(keymapOverrideFor("quit",),).toBeUndefined();
    expect(keymapOverrideFor("help",),).toBe("x",);

    applyTuiKeymapOverrides(undefined, ["quit", "help",],);
    expect(keymapOverrideFor("help",),).toBeUndefined();
  });
});
