// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";

import {
  healMalformedToolArgs,
  healToolCallArguments,
} from "./tool-args-heal";

describe("healToolCallArguments", () => {
  test("valid JSON object is returned byte-for-byte, not healed", () => {
    const raw = '{"path":"src/x.ts","limit":3}';
    const r = healToolCallArguments(raw,);
    expect(r.ok,).toBe(true,);
    if (!r.ok) { throw new Error("unreachable",); }
    expect(r.healed,).toBe(false,);
    expect(r.healedText,).toBe(raw,);
    expect(r.value,).toEqual({ path: "src/x.ts", limit: 3, },);
  });

  test("nested valid object parses without healing", () => {
    const raw = '{"a":{"b":["c",{"d":true}]}}';
    const r = healToolCallArguments(raw,);
    expect(r.ok,).toBe(true,);
    if (!r.ok) { throw new Error("unreachable",); }
    expect(r.healed,).toBe(false,);
    expect(r.value,).toEqual({ a: { b: ["c", { d: true, },], }, },);
  });

  test("valid JSON array fails closed without healing", () => {
    expect(healToolCallArguments("[1,2]",).ok,).toBe(false,);
  });

  test("valid JSON null fails closed without healing", () => {
    expect(healToolCallArguments("null",).ok,).toBe(false,);
  });

  test("fenced ```json block is healed", () => {
    const raw = '```json\n{"path":"a.ts"}\n```';
    const r = healToolCallArguments(raw,);
    expect(r.ok,).toBe(true,);
    if (!r.ok) { throw new Error("unreachable",); }
    expect(r.healed,).toBe(true,);
    expect(r.value,).toEqual({ path: "a.ts", },);
    expect(r.raw,).toBe(raw,);
  });

  test("fenced block without a language tag is healed", () => {
    const r = healToolCallArguments('```\n{"a":1}\n```',);
    expect(r.ok,).toBe(true,);
    if (!r.ok) { throw new Error("unreachable",); }
    expect(r.healed,).toBe(true,);
    expect(r.value,).toEqual({ a: 1, },);
  });

  test("trailing comma is healed", () => {
    const r = healToolCallArguments('{"a":1,}',);
    expect(r.ok,).toBe(true,);
    if (!r.ok) { throw new Error("unreachable",); }
    expect(r.healed,).toBe(true,);
    expect(r.value,).toEqual({ a: 1, },);
  });

  test("trailing commas before nested closers are healed", () => {
    const r = healToolCallArguments('{"a":[1,2,],"b":{"c":3,},}',);
    expect(r.ok,).toBe(true,);
    if (!r.ok) { throw new Error("unreachable",); }
    expect(r.value,).toEqual({ a: [1, 2,], b: { c: 3, }, },);
  });

  test("single-quoted keys and values are healed", () => {
    const r = healToolCallArguments("{'path':'src/x.ts','n':2}",);
    expect(r.ok,).toBe(true,);
    if (!r.ok) { throw new Error("unreachable",); }
    expect(r.healed,).toBe(true,);
    expect(r.value,).toEqual({ path: "src/x.ts", n: 2, },);
  });

  test("single-quoted string containing a double quote keeps its meaning", () => {
    const r = healToolCallArguments("{'s':'say \"hi\"'}",);
    expect(r.ok,).toBe(true,);
    if (!r.ok) { throw new Error("unreachable",); }
    expect(r.value,).toEqual({ s: 'say "hi"', },);
  });

  test("smart quotes are healed", () => {
    const r = healToolCallArguments("{\u201cpath\u201d:\u201ca.ts\u201d}",);
    expect(r.ok,).toBe(true,);
    if (!r.ok) { throw new Error("unreachable",); }
    expect(r.healed,).toBe(true,);
    expect(r.value,).toEqual({ path: "a.ts", },);
  });

  test("raw newline inside a string literal is healed", () => {
    const raw = '{"text":"line1\nline2"}';
    const r = healToolCallArguments(raw,);
    expect(r.ok,).toBe(true,);
    if (!r.ok) { throw new Error("unreachable",); }
    expect(r.healed,).toBe(true,);
    expect(r.value,).toEqual({ text: "line1\nline2", },);
  });

  test("missing closing brackets are repaired", () => {
    const r = healToolCallArguments('{"a":{"b":1',);
    expect(r.ok,).toBe(true,);
    if (!r.ok) { throw new Error("unreachable",); }
    expect(r.healed,).toBe(true,);
    expect(r.value,).toEqual({ a: { b: 1, }, },);
  });

  test("stray trailing closer is dropped", () => {
    const r = healToolCallArguments('{"a":1}}',);
    expect(r.ok,).toBe(true,);
    if (!r.ok) { throw new Error("unreachable",); }
    expect(r.healed,).toBe(true,);
    expect(r.value,).toEqual({ a: 1, },);
  });

  test("combined shapes heal in one pass", () => {
    const raw = "```json\n{'q':'what next','n':[1,2,]\n```";
    const r = healToolCallArguments(raw,);
    expect(r.ok,).toBe(true,);
    if (!r.ok) { throw new Error("unreachable",); }
    expect(r.value,).toEqual({ q: "what next", n: [1, 2,], },);
  });

  test("escapes inside valid strings survive untouched", () => {
    const raw = '{"s":"a\\nb"}';
    const r = healToolCallArguments(raw,);
    expect(r.ok,).toBe(true,);
    if (!r.ok) { throw new Error("unreachable",); }
    expect(r.healed,).toBe(false,);
    expect(r.value,).toEqual({ s: "a\nb", },);
  });

  test("a comma inside a string literal is not read as a trailing comma", () => {
    const r = healToolCallArguments('{"a":1,"b":"x,}"}',);
    expect(r.ok,).toBe(true,);
    if (!r.ok) { throw new Error("unreachable",); }
    expect(r.healed,).toBe(false,);
    expect(r.value,).toEqual({ a: 1, b: "x,}", },);
  });

  test("healing is idempotent", () => {
    const first = healToolCallArguments("{'a':[1,2,]",);
    expect(first.ok,).toBe(true,);
    if (!first.ok) { throw new Error("unreachable",); }
    const second = healToolCallArguments(first.healedText,);
    expect(second.ok,).toBe(true,);
    if (!second.ok) { throw new Error("unreachable",); }
    expect(second.healed,).toBe(false,);
    expect(second.value,).toEqual(first.value,);
  });

  test("garbage input fails closed with the raw input retained", () => {
    const raw = "completely not json";
    const r = healToolCallArguments(raw,);
    expect(r.ok,).toBe(false,);
    if (r.ok) { throw new Error("unreachable",); }
    expect(r.raw,).toBe(raw,);
    expect(r.error,).toBeInstanceOf(Error,);
  });

  test("mixed-up closer fails closed instead of changing meaning", () => {
    expect(healToolCallArguments('{"a":1]',).ok,).toBe(false,);
  });

  test("stray semicolon suffix is not a healing shape and fails closed", () => {
    expect(healToolCallArguments("{\n  'a': 1,\n};",).ok,).toBe(false,);
  });
});

describe("healMalformedToolArgs", () => {
  test("does not heal garbage and keeps the raw string", () => {
    const r = healMalformedToolArgs("{{{nope",);
    expect(r.ok,).toBe(false,);
    if (r.ok) { throw new Error("unreachable",); }
    expect(r.raw,).toBe("{{{nope",);
  });

  test("heals an unbalanced single-quoted object", () => {
    const r = healMalformedToolArgs("{'tool':'ctx_read'",);
    expect(r.ok,).toBe(true,);
    if (!r.ok) { throw new Error("unreachable",); }
    expect(r.healed,).toBe(true,);
    expect(r.value,).toEqual({ tool: "ctx_read", },);
  });
});
