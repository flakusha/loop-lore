// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Tests for the SFX cue matcher: marked actions only, keyword → sound. */
import { describe, expect, test, } from "bun:test";
import { detectSfxCues, } from "./sfx-triggers";

describe("detectSfxCues", () => {
  test("maps marked actions to library sounds in text order", () => {
    const text = "She pushed on. *door creaks open* Then *the sword flashes* and *a spell crackles*.";
    expect(detectSfxCues(text,).map((cue,) => cue.sound),).toEqual(["door", "sword", "spell",],);
  });

  test("keeps the marker text and its offset", () => {
    const text = "Hi. *footsteps approach*";
    const [cue,] = detectSfxCues(text,);
    expect(cue!.text,).toBe("*footsteps approach*",);
    expect(text.slice(cue!.index,),).toBe("*footsteps approach*",);
  });

  test("ignores unmarked prose mentions", () => {
    expect(detectSfxCues("The sword lay on the table next to the door.",),).toEqual([],);
  });

  test("ignores markers with no known sound", () => {
    expect(detectSfxCues("*she smiles* and *he nods*",),).toEqual([],);
  });

  test("returns nothing for empty or marker-free text", () => {
    expect(detectSfxCues("",),).toEqual([],);
    expect(detectSfxCues("plain narration",),).toEqual([],);
  });
});
