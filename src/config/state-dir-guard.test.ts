// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { homedir, } from "node:os";
import path from "node:path";
import { DATA_DIR, } from "./constants";
import { resolveInstanceDir, } from "./state-dir";

const FORBIDDEN = path.join(homedir(), ".local", "state", "loop-lore",);

describe("state dir guard (tests must never target real default instance)", () => {
  test("resolveInstanceDir() does not resolve under ~/.local/state/loop-lore", () => {
    expect(resolveInstanceDir().startsWith(FORBIDDEN + path.sep,),).toBe(false,);
    expect(resolveInstanceDir(),).not.toBe(FORBIDDEN,);
  });

  test("DATA_DIR does not resolve under ~/.local/state/loop-lore", () => {
    expect(DATA_DIR.startsWith(FORBIDDEN + path.sep,),).toBe(false,);
  });

  test("LOOP_LORE_SPILL_DIR does not resolve under ~/.local/state/loop-lore", () => {
    const spill = process.env.LOOP_LORE_SPILL_DIR;
    if (spill) {
      expect(spill.startsWith(FORBIDDEN + path.sep,),).toBe(false,);
    }
  });
});
