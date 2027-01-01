// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Contract tests for config parsing + object helpers. */
import { describe, expect, test, } from "bun:test";
import {
  coerceValue,
  deepMerge,
  getTypeOfPath,
  normalizeConfig,
  parseFileContent,
  parseFiniteNumber,
  setByPath,
} from "./parse";

describe("deepMerge", () => {
  test("overrides win over base scalars; base keys are kept", () => {
    expect(deepMerge({ a: 1, b: "keep", }, { a: 2, },),).toEqual({ a: 2, b: "keep", },);
  });

  test("nested objects merge recursively instead of replacing", () => {
    expect(deepMerge(
      { server: { host: "0.0.0.0", port: 3000, }, },
      { server: { host: "0.0.0.0", port: 8080, }, },
    ),).toEqual({ server: { host: "0.0.0.0", port: 8080, }, },);
  });

  test("undefined overrides are skipped; arrays replace instead of merging", () => {
    expect(deepMerge({ a: 1, list: [1, 2,], }, { a: undefined, list: [3,], },),).toEqual({ a: 1, list: [3,], },);
  });

  test("null override replaces the base value", () => {
    expect(deepMerge({ a: 1 as number | null, }, { a: null, },),).toEqual({ a: null, },);
  });

  test("null override of an object value replaces it instead of recursing", () => {
    expect(deepMerge({ a: { b: 1, }, } as Record<string, unknown>, { a: null, },),).toEqual({ a: null, },);
  });
});

describe("setByPath", () => {
  test("sets nested paths, creating intermediate objects", () => {
    const obj: Record<string, unknown> = {};
    setByPath(obj, "server.port", 8080,);
    expect(obj,).toEqual({ server: { port: 8080, }, },);
  });

  test("existing intermediate objects are preserved", () => {
    const obj: Record<string, unknown> = { server: { host: "h", }, };
    setByPath(obj, "server.port", 1,);
    expect(obj,).toEqual({ server: { host: "h", port: 1, }, },);
  });

  test("null intermediates are replaced by objects", () => {
    const target: Record<string, unknown> = { a: null, };
    setByPath(target, "a.b", 1,);
    expect(target,).toEqual({ a: { b: 1, }, },);
  });

  test("scalar intermediates are replaced by objects", () => {
    const obj: Record<string, unknown> = { server: "oops", };
    setByPath(obj, "server.port", 1,);
    expect(obj,).toEqual({ server: { port: 1, }, },);
  });

  test("rejects prototype-pollution segments before any write", () => {
    for (
      const path of [
        "__proto__.polluted",
        "constructor.prototype.polluted",
        "prototype.polluted",
        "server.__proto__.polluted",
      ]
    ) {
      const obj: Record<string, unknown> = {};
      expect(() => setByPath(obj, path, true,)).toThrow(/Unsafe config path/,);
      expect(obj,).toEqual({},);
    }

    expect(Object.hasOwn(Object.prototype, "polluted",),).toBe(false,);
  });
});

describe("coerceValue", () => {
  test("number targets parse to numbers", () => {
    expect(coerceValue("42", "number",),).toBe(42,);
    expect(coerceValue("", "number",),).toBe(0,);
    expect(coerceValue("Infinity", "number",),).toBe(0,);
    expect(coerceValue("abc", "number",),).toBe(0,);
  });

  test("parseFiniteNumber rejects blank, non-finite and out-of-range values", () => {
    expect(parseFiniteNumber("12.5", 7,),).toBe(12.5,);
    expect(parseFiniteNumber("   ", 7,),).toBe(7,);
    expect(parseFiniteNumber("Infinity", 7,),).toBe(7,);
    expect(parseFiniteNumber("-2", 7, 0,),).toBe(7,);
  });

  test("boolean targets accept documented literals and reject the rest", () => {
    expect(coerceValue("true", "boolean",),).toBe(true,);
    expect(coerceValue("1", "boolean",),).toBe(true,);
    expect(coerceValue("yes", "boolean",),).toBe(true,);
    expect(coerceValue("false", "boolean",),).toBe(false,);
    expect(coerceValue("0", "boolean",),).toBe(false,);
    expect(coerceValue("off", "boolean",),).toBe(false,);
    expect(() => coerceValue("maybe", "boolean",)).toThrow(/Cannot coerce/,);
  });

  test("other targets pass the string through unchanged", () => {
    expect(coerceValue("abc", "string",),).toBe("abc",);
    expect(coerceValue("123", "string",),).toBe("123",);
  });

  test("array targets parse JSON arrays, comma lists, and reject malformed JSON", () => {
    expect(coerceValue('["a", "b"]', "array",),).toEqual(["a", "b",],);
    expect(coerceValue('[{"origin": "http://127.0.0.1:1"}]', "array",),).toEqual([{ origin: "http://127.0.0.1:1", },],);
    expect(coerceValue("a, b ,c", "array",),).toEqual(["a", "b", "c",],);
    expect(coerceValue("", "array",),).toEqual([],);
    expect(() => coerceValue('["a"', "array",)).toThrow(/Cannot coerce .* to array/,);
  });
});

describe("getTypeOfPath", () => {
  const obj = { server: { port: 8080, name: null, }, tags: ["a",], };

  test("reports the typeof of the resolved path", () => {
    expect(getTypeOfPath(obj, "server.port",),).toBe("number",);
    expect(getTypeOfPath(obj, "server",),).toBe("object",);
    expect(getTypeOfPath(obj, "server.name",),).toBe("object",); // null
    expect(getTypeOfPath(obj, "tags",),).toBe("array",);
  });

  test("missing or non-traversable paths fall back to string", () => {
    expect(getTypeOfPath(obj, "server.port.deeper",),).toBe("string",);
    expect(getTypeOfPath(obj, "nope.nada",),).toBe("string",); // undefined intermediate
  });
});

describe("parseFileContent", () => {
  test("parses yaml and yml", () => {
    expect(parseFileContent("server:\n  port: 8080\n", "yaml",),).toEqual({ server: { port: 8080, }, },);
    expect(parseFileContent("server:\n  port: 8080\n", "yml",),).toEqual({ server: { port: 8080, }, },);
  });

  test("parses toml", () => {
    expect(parseFileContent("[server]\nport = 8080\n", "toml",),).toEqual({ server: { port: 8080, }, },);
  });

  test("rejects unknown extensions", () => {
    expect(() => parseFileContent("{}", "json",)).toThrow("Unknown config file extension: .json",);
  });
});

describe("normalizeConfig", () => {
  test("strips null and empty-string leaves so defaults survive", () => {
    expect(normalizeConfig({ a: "", b: null, c: 1, },),).toEqual({ c: 1, },);
  });

  test("recurses into nested objects but preserves arrays", () => {
    expect(normalizeConfig({ server: { host: "", port: 1, }, tags: ["", "x",], },),).toEqual(
      { server: { port: 1, }, tags: ["", "x",], },
    );
  });

  test("drops empty objects entirely only leaf-by-leaf (empty objects are preserved)", () => {
    expect(normalizeConfig({ nested: {}, },),).toEqual({ nested: {}, },);
  });
});
