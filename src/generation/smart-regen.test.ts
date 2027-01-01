// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import {
  appendStylePrompt,
  buildStylePrompt,
  isValidRegenStyle,
  type RegenStyle,
  VALID_REGEN_STYLES,
} from "./smart-regen";

describe("isValidRegenStyle", () => {
  test("accepts every shipped style key", () => {
    for (const style of Object.keys(VALID_REGEN_STYLES,)) {
      expect(isValidRegenStyle(style,),).toBe(true,);
    }
  });

  test("rejects unknown and non-string values", () => {
    expect(isValidRegenStyle("bogus",),).toBe(false,);
    expect(isValidRegenStyle("",),).toBe(false,);
    expect(isValidRegenStyle(null,),).toBe(false,);
    expect(isValidRegenStyle(42,),).toBe(false,);
    expect(isValidRegenStyle(undefined,),).toBe(false,);
  });
});

describe("buildStylePrompt", () => {
  test("null style yields no instruction", () => {
    expect(buildStylePrompt(null,),).toBeNull();
  });

  test("known styles yield their instruction text", () => {
    expect(buildStylePrompt("darker",),).toBe("Rewrite with a darker, more intense tone.",);
    const shorter: string = VALID_REGEN_STYLES.shorter ?? "";
    expect(buildStylePrompt("shorter",),).toBe(shorter,);
  });

  test("unknown styles (unchecked casts) yield null instead of throwing", () => {
    expect(buildStylePrompt("bogus" as RegenStyle,),).toBeNull();
  });
});

describe("appendStylePrompt", () => {
  const style = "Rewrite significantly shorter and more concise.";

  test("appends to the first system message only", () => {
    const messages = [
      { role: "system", content: "Main system", },
      { role: "user", content: "hello", },
      { role: "system", content: "Auxiliary section", },
    ];

    const out = appendStylePrompt(messages, style,);
    expect(out[0]?.content,).toBe(`Main system\n\n${style}`,);
    expect(out[1],).toEqual({ role: "user", content: "hello", },);
    expect(out[2]?.content,).toBe("Auxiliary section",);
  });

  test("prepends a system message when none exists", () => {
    const out = appendStylePrompt([{ role: "user", content: "hello", },], style,);
    expect(out,).toEqual([
      { role: "system", content: style, },
      { role: "user", content: "hello", },
    ],);
  });

  test("empty prompt becomes a lone system message", () => {
    const sysMsg: { role: "system"; content: string } = { role: "system", content: style, };
    const none: Array<{ role: "system"; content: string }> = [];
    expect(appendStylePrompt(none, style,),).toEqual([sysMsg,],);
  });

  test("input array and messages are never mutated", () => {
    const messages = [{ role: "system", content: "Main system", },];
    const out = appendStylePrompt(messages, style,);
    expect(messages[0]?.content,).toBe("Main system",);
    expect(out,).not.toBe(messages,);
    expect(out[0],).not.toBe(messages[0],);
  });
});
