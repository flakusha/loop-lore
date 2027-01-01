// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import {
  applySuggestion,
  computeSuggestions,
  insertTextForValue,
} from "./omni-suggest";

describe("omni-suggest static vocabulary", () => {
  test("completes field names from the server registry on a partial token", () => {
    const result = computeSuggestions("in", 2,);
    expect(result,).not.toBeNull();
    expect(result!.start,).toBe(0,);
    expect(result!.end,).toBe(2,);
    const tokens = result!.candidates.map((candidate,) => candidate.insertText);
    expect(tokens,).toContain("in:",);
    expect(tokens,).toContain("in-chat:",);

    const role = computeSuggestions("tavern ro", 9,);
    expect(role,).not.toBeNull();
    expect(role!.start,).toBe(7,);
    expect(role!.end,).toBe(9,);
    expect(role!.candidates.map((candidate,) => candidate.insertText),).toEqual(["role:",],);

    const has = computeSuggestions("ha", 2,);
    expect(has!.candidates.map((candidate,) => candidate.insertText),).toContain("has:",);
  });

  test("completes static enum values after field:", () => {
    const surfaces = computeSuggestions("in:", 3,);
    expect(surfaces!.candidates.map((candidate,) => candidate.insertText),).toEqual([
      "in:assets",
      "in:chats",
      "in:messages",
      "in:characters",
    ],);

    const role = computeSuggestions("role:as", 7,);
    expect(role!.candidates.map((candidate,) => candidate.insertText),).toEqual(["role:assistant",],);

    const visibility = computeSuggestions("visibility:pr", 13,);
    expect(visibility!.candidates.map((candidate,) => candidate.insertText),).toContain(
      "visibility:private",
    );

    const archived = computeSuggestions("archived:", 9,);
    expect(archived!.candidates.map((candidate,) => candidate.insertText),).toEqual([
      "archived:true",
      "archived:false",
    ],);
  });

  test("hides on empty query, no match, unknown field, or field without enums", () => {
    expect(computeSuggestions("", 0,),).toBeNull();
    expect(computeSuggestions("   ", 3,),).toBeNull();
    expect(computeSuggestions("tavern ", 7,),).toBeNull();
    expect(computeSuggestions("zzz", 3,),).toBeNull();
    expect(computeSuggestions("bogus:", 6,),).toBeNull();
    expect(computeSuggestions("filename:", 9,),).toBeNull();
    expect(computeSuggestions('tag:"two', 9,),).toBeNull();
    expect(computeSuggestions("in:mes", 3,),).not.toBeNull();
  });

  test("accept replaces only the caret token and preserves a leading negation", () => {
    const multi = computeSuggestions("tavern role:us", 14,);
    expect(multi,).not.toBeNull();
    expect(applySuggestion("tavern role:us", multi!, "role:user",),).toEqual({
      value: "tavern role:user",
      caret: 16,
    },);

    const negated = computeSuggestions("-in:as", 6,);
    expect(negated!.start,).toBe(1,);
    expect(applySuggestion("-in:as", negated!, "in:assets",),).toEqual({
      value: "-in:assets",
      caret: 10,
    },);
  });

  test("insertText quotes values needing quotes and escapes only inside quotes", () => {
    expect(insertTextForValue("private",),).toBe("private",);
    expect(insertTextForValue("two words",),).toBe('"two words"',);
    expect(insertTextForValue('say "hi"\\now',),).toBe('"say \\"hi\\"\\\\now"',);
    expect(insertTextForValue("",),).toBe('""',);
    expect(insertTextForValue("a\\b",),).toBe("a\\b",);
  });

  test("accept path produces exact quoted insertText for a value needing quotes", () => {
    const insertText = `tag:${insertTextForValue("two words",)}`;
    expect(insertText,).toBe('tag:"two words"',);
    const quoted = computeSuggestions("tag:x", 5,);
    expect(quoted,).toBeNull();
    const applied = applySuggestion("tavern tag:x", { start: 7, end: 12, }, insertText,);
    expect(applied,).toEqual({ value: 'tavern tag:"two words"', caret: 22, },);
  });
});
