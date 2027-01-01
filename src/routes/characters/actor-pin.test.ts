// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit tests for `settingsWithActorPin` — the pure merge behind the
 * actorPin write path: trimmed values set the pin halves, null/blank
 * clears them, a present model prunes the legacy modelId alias, and
 * unrelated settings keys survive untouched.
 */
import { describe, expect, test, } from "bun:test";
import { settingsWithActorPin, } from "./actor-pin";

describe("settingsWithActorPin", () => {
  test("trimmed non-empty values set the pin halves and keep other keys", () => {
    const input = JSON.stringify({ tags: ["x",], provider: "old-p", system: "sys", },);
    const result = settingsWithActorPin(input, { provider: " pin-p ", model: "pin-m", },);
    expect(JSON.parse(result ?? "{}",),).toEqual({ tags: ["x",], system: "sys", provider: "pin-p", model: "pin-m", },);
  });

  test("null settings start from an empty base", () => {
    const result = settingsWithActorPin(null, { provider: "p", model: "m", },);
    expect(result,).toBe(JSON.stringify({ provider: "p", model: "m", },),);
  });

  test("undefined pin halves leave existing values alone", () => {
    const input = JSON.stringify({ provider: "keep-p", model: "keep-m", modelId: "legacy", },);
    const result = settingsWithActorPin(input, {},);
    expect(JSON.parse(result ?? "{}",),).toEqual({ provider: "keep-p", model: "keep-m", modelId: "legacy", },);
  });

  test("null or blank pin halves clear their key", () => {
    const input = JSON.stringify({ provider: "p", model: "m", extra: 1, },);
    const result = settingsWithActorPin(input, { provider: null, model: "   ", },);
    expect(JSON.parse(result ?? "{}",),).toEqual({ extra: 1, },);
  });

  test("a present model prunes the legacy modelId alias, an absent model keeps it", () => {
    const pruned = settingsWithActorPin(JSON.stringify({ modelId: "legacy-m", },), { model: "m", },);
    expect(JSON.parse(pruned ?? "{}",),).toEqual({ model: "m", },);

    const kept = settingsWithActorPin(JSON.stringify({ modelId: "legacy-m", },), { provider: "p", },);
    expect(JSON.parse(kept ?? "{}",),).toEqual({ provider: "p", modelId: "legacy-m", },);
  });

  test("non-object JSON payloads (null, arrays, garbage) fall back to an empty base", () => {
    for (const settings of ["null", "[1,2]", "{not json", '"str"', "42",]) {
      const result = settingsWithActorPin(settings, { provider: "p", },);
      expect(JSON.parse(result ?? "{}",),).toEqual({ provider: "p", },);
    }
  });

  test("the input string is never mutated or shared with the result", () => {
    const input = JSON.stringify({ provider: "old", tags: ["a",], },);
    const snapshot = input;
    const result = settingsWithActorPin(input, { provider: "new", },);
    expect(input,).toBe(snapshot,);
    const parsed = JSON.parse(result ?? "{}",) as { tags?: string[] };
    parsed.tags?.push("b",);
    expect(JSON.parse(input,),).toEqual({ provider: "old", tags: ["a",], },);
  });
});
