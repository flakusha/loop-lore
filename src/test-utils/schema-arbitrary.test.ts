// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { TSchema, } from "@sinclair/typebox";
import { Value, } from "@sinclair/typebox/value";
import { describe, expect, test, } from "bun:test";
import { t, } from "elysia";
import * as fc from "fast-check";
import * as actors from "../validation/schemas/actors";
import * as assets from "../validation/schemas/assets";
import * as chat from "../validation/schemas/chat";
import * as responses from "../validation/schemas/responses";
import * as wardrobe from "../validation/schemas/wardrobe";
import { isJsonRoundTrippable, isTypeBoxSchema, schemaToArbitrary, } from "./schema-arbitrary";

/** Every sample the mapper emits must satisfy the schema it came from. */
async function checkAllValid(schema: TSchema, n = 50,): Promise<unknown[]> {
  const samples = await fc.sample(schemaToArbitrary(schema,), { numRuns: n, },);
  for (const value of samples) {
    expect(Value.Check(schema, value,),).toBe(true,);
  }

  return samples;
}

const PRIMITIVES: Record<string, TSchema> = {
  string: t.String(),
  "bounded string": t.String({ minLength: 3, maxLength: 12, },),
  uuid: t.String({ format: "uuid", },),
  email: t.String({ format: "email", },),
  "date-time": t.String({ format: "date-time", },),
  date: t.String({ format: "date", },),
  uri: t.String({ format: "uri", },),
  pattern: t.String({ pattern: "^[A-Z]{3}-[0-9]{4}$", },),
  integer: t.Integer(),
  "bounded integer": t.Integer({ minimum: 0, maximum: 5, },),
  "exclusive integer": t.Integer({ exclusiveMinimum: 0, exclusiveMaximum: 5, },),
  number: t.Number(),
  "bounded number": t.Number({ minimum: -1, maximum: 1, },),
  boolean: t.Boolean(),
  null: t.Null(),
  array: t.Array(t.String(), { maxItems: 3, },),
  "non-empty array": t.Array(t.Integer(), { minItems: 1, maxItems: 2, },),
  object: t.Object({ a: t.String(), b: t.Integer(), },),
  "nested object": t.Object({ inner: t.Object({ x: t.Boolean(), },), },),
  union: t.Union([t.String(), t.Integer(),],),
  dateNode: t.Date(),
};

describe("schemaToArbitrary emits schema-valid values", async () => {
  for (const [name, schema,] of Object.entries(PRIMITIVES,)) {
    test(`every sample of ${name} passes Value.Check`, async () => {
      await checkAllValid(schema,);
    });
  }
});

describe("Elysia numeric coercion quirk", async () => {
  test("t.Integer never generates the string-coercion branch", async () => {
    const schema = t.Integer({ minimum: 0, maximum: 5, },);
    for (const value of await checkAllValid(schema, 200,)) {
      expect(typeof value,).toBe("number",);
      expect(value as number,).toBeGreaterThanOrEqual(0,);
      expect(value as number,).toBeLessThanOrEqual(5,);
    }
  });

  test("t.Numeric never generates the string-coercion branch", async () => {
    const schema = t.Numeric({ minimum: 1, },);
    for (const value of await checkAllValid(schema, 200,)) {
      expect(typeof value,).toBe("number",);
      expect(value as number,).toBeGreaterThanOrEqual(1,);
    }
  });

  test("exclusive bounds stay inside the open interval", async () => {
    const schema = t.Integer({ exclusiveMinimum: 0, exclusiveMaximum: 4, },);
    for (const value of await checkAllValid(schema, 200,)) {
      expect(value,).toBeGreaterThan(0,);
      expect(value,).toBeLessThan(4,);
    }
  });
});

describe("optional object properties", async () => {
  test("optional keys are sometimes generated and sometimes omitted", async () => {
    const schema = t.Object({ requiredKey: t.String(), optionalKey: t.Optional(t.Integer(),), },);
    let withOptional = 0;
    let withoutOptional = 0;
    for (const value of await checkAllValid(schema, 300,)) {
      const record = value as Record<string, unknown>;
      if ("optionalKey" in record) { withOptional++; }
      else { withoutOptional++; }
    }

    expect(withOptional,).toBeGreaterThan(0,);
    expect(withoutOptional,).toBeGreaterThan(0,);
  });

  test("required keys are always present", async () => {
    for (const value of await checkAllValid(t.Object({ id: t.String(), },), 100,)) {
      expect(Object.keys(value as object,),).toEqual(["id",],);
    }
  });

  test("minProperties lifts optional keys to mandatory until the floor is met", async () => {
    // `minProperties` counts PRESENT keys; without promotion the mapper emits
    // `{}` and every property test reports mapper drift (NpcStateBody).
    const schema = t.Object(
      { a: t.Optional(t.String(),), b: t.Optional(t.Integer(),), c: t.Optional(t.Boolean(),), },
      { minProperties: 2, },
    );

    for (const value of await checkAllValid(schema, 200,)) {
      expect(Object.keys(value as object,).length,).toBeGreaterThanOrEqual(2,);
    }
  });
});

describe("closed value sets", async () => {
  test("enum emits only declared members", async () => {
    const members = ["alpha", "beta", "gamma",] as [string, ...string[],];
    for (const value of await checkAllValid(t.UnionEnum(members,), 200,)) {
      expect(members,).toContain(value as string,);
    }
  });

  test("const always emits the literal", async () => {
    for (const value of await checkAllValid(t.Literal("fixed",), 50,)) {
      expect(value,).toBe("fixed",);
    }
  });

  test("pattern strings always match the pattern", async () => {
    const pattern = "^[A-Z]{3}-[0-9]{4}$";
    for (const value of await checkAllValid(t.String({ pattern, },), 100,)) {
      expect(new RegExp(pattern,).test(value as string,),).toBe(true,);
    }
  });

  test("length bounds are honored", async () => {
    for (const value of await checkAllValid(t.String({ minLength: 5, maxLength: 7, },), 100,)) {
      expect((value as string).length,).toBeGreaterThanOrEqual(5,);
      expect((value as string).length,).toBeLessThanOrEqual(7,);
    }
  });
});

/**
 * True when every leaf of the schema node is a small closed set (boolean,
 * enum of at most 3, or const): such a schema has at most 2^n distinct
 * values by design, so sampling both values is full variation, not a freeze.
 * @param node - schema node to classify
 * @returns whether the node can only ever produce a small closed value set
 */
function isClosedLeafSet(node: Record<string, unknown>,): boolean {
  if (node["type"] === "boolean" || "const" in node) { return true; }
  const enumValues = node["enum"];
  if (Array.isArray(enumValues,) && enumValues.length <= 3) { return true; }
  if (node["type"] === "object") {
    const props = node["properties"] as Record<string, Record<string, unknown>> | undefined;
    return props !== undefined && Object.values(props,).every((prop,) => isClosedLeafSet(prop,));
  }

  if (node["type"] === "array") {
    const items = node["items"] as Record<string, unknown> | undefined;
    return items !== undefined && isClosedLeafSet(items,);
  }

  const branches = (node["anyOf"] ?? node["oneOf"]) as Record<string, unknown>[] | undefined;
  return branches !== undefined && branches.every((branch,) => isClosedLeafSet(branch,));
}

/**
 * A constant passes every `Value.Check` assertion, so validity alone cannot
 * tell a working arbitrary from one that emits a single value forever. These
 * tests pin the SPREAD: each schema must yield many distinct values.
 */
describe("arbitrary diversity — a constant must not masquerade as a generator", async () => {
  // Distinctness must count SERIALIZED values: `new Set` over object references
  // counts identity, so a schema emitting `{}` on every run still reports 50
  // distinct and this whole block passes on a frozen generator.
  const distinctOver = async (schema: TSchema, runs = 200, seed = 20260101,): Promise<number> =>
    new Set(
      (await fc.sample(schemaToArbitrary(schema,), { numRuns: runs, seed, },))
        .map((v,) => JSON.stringify(v,)),
    ).size;

  // `schemaToArbitrary` is typed `Arbitrary<unknown>`; a `type: "string"` node
  // always yields strings, so narrowing here is sound and keeps the asserts typed.
  const sampleStrings = async (schema: TSchema, runs = 200, seed = 20260101,): Promise<string[]> =>
    await fc.sample(schemaToArbitrary(schema,).map((v,) => v as string), { numRuns: runs, seed, },);

  test("a minimum-only number spans values above the bound", async () => {
    // Regression: `(declared.min ?? 0) >= (declared.max ?? 0)` treated an absent
    // maximum as 0, so every "minimum only" number collapsed to `fc.constant`.
    expect(await distinctOver(t.Numeric({ minimum: 1, },),),).toBeGreaterThan(20,);
    expect(await distinctOver(t.Number({ minimum: 10, },),),).toBeGreaterThan(20,);
  });

  test("an unconstrained number spans values on both sides of zero", async () => {
    expect(await distinctOver(t.Numeric({},),),).toBeGreaterThan(20,);
    const values = await fc.sample(schemaToArbitrary(t.Numeric({},),), { numRuns: 200, seed: 20260101, },) as number[];
    expect(values.some((v,) => v < 0),).toBe(true,);
    expect(values.some((v,) => v > 0),).toBe(true,);
  });

  test("a maximum-only number spans values below the bound", async () => {
    expect(await distinctOver(t.Numeric({ maximum: 10, },),),).toBeGreaterThan(20,);
    expect(await distinctOver(t.Numeric({ minimum: -5, },),),).toBeGreaterThan(20,);
  });

  test("a minimum-only integer spans values above the bound", async () => {
    expect(await distinctOver(t.Integer({ minimum: 1000, },),),).toBeGreaterThan(20,);
  });

  test("pattern AND length bounds hold on every sample", async () => {
    // Regression: `stringMatching` has `maxLength` but no `minLength`, so the
    // mapper's length constraints vanished and 80% of samples were invalid.
    const pattern = "^[a-z]+$";
    const schema = t.String({ pattern, minLength: 5, maxLength: 5, },);
    const re = new RegExp(pattern,);
    const samples = await sampleStrings(schema,);

    for (const sample of samples) {
      expect(sample.length,).toBe(5,);
      expect(re.test(sample,),).toBe(true,);
      expect(Value.Check(schema, sample,),).toBe(true,);
    }

    expect(new Set(samples,).size,).toBeGreaterThan(20,);
  });

  test("pattern with a wide length range stays inside it", async () => {
    const schema = t.String({ pattern: "\\S", minLength: 4, maxLength: 9, },);
    for (const sample of await sampleStrings(schema,)) {
      expect(sample.length,).toBeGreaterThanOrEqual(4,);
      expect(sample.length,).toBeLessThanOrEqual(9,);
    }
  });

  test("contradictory bounds throw instead of emitting a value the schema rejects", async () => {
    // No value satisfies `minimum: 5, maximum: 3`. Emitting `fc.constant(5)`
    // produced a value `Value.Check` rejects, so the fuzz test lied.
    const unsatisfiable = /unsatisfiable bounds/;
    expect(() => schemaToArbitrary(t.Integer({ minimum: 5, maximum: 3, },),)).toThrow(unsatisfiable,);
    expect(() => schemaToArbitrary(t.Number({ minimum: 5, maximum: 3, },),)).toThrow(unsatisfiable,);
    expect(() => schemaToArbitrary(t.Object({ n: t.Number({ minimum: 5, maximum: 3, },), },),))
      .toThrow(unsatisfiable,);
  });

  test("equal bounds still emit the one valid value", async () => {
    // The single satisfiable point is NOT a contradiction — it must not throw.
    const cases: [TSchema, number,][] = [
      [t.Integer({ minimum: 5, maximum: 5, },), 5,],
      [t.Number({ minimum: 2.5, maximum: 2.5, },), 2.5,],
    ];

    for (const [schema, expected,] of cases) {
      for (const value of await checkAllValid(schema, 20,)) { expect(value,).toBe(expected,); }
    }
  });

  test("a Record map spans keys AND values, not one constant object", async () => {
    // Regression: `Type.Record(String(), T)` emits `patternProperties` with no
    // `properties` and no `additionalProperties`. The mapper read neither, so
    // every draw was `{}` — valid on every run, which is exactly why the freeze
    // survived a green suite. Asserting only `Value.Check` would pass here too.
    const schema = t.Object({ map: t.Record(t.String(), t.String(),), },);
    const samples = await fc.sample(schemaToArbitrary(schema,), { numRuns: 200, seed: 20260101, },);

    expect(await distinctOver(schema,),).toBeGreaterThan(100,);
    for (const value of samples) {
      expect(Value.Check(schema, value,),).toBe(true,);
      const map = (value as { map: Record<string, string> }).map;
      // Non-empty: an empty map IS valid, so only the spread can catch the freeze.
      expect(Object.keys(map,).length,).toBeGreaterThan(0,);
      for (const leaf of Object.values(map,)) { expect(typeof leaf,).toBe("string",); }
    }
  });

  test("the frozen corpus schemas are varied, not constant", async () => {
    // The two production schemas a corpus sweep found emitting ONE distinct value
    // across 50 samples. `Value.Check` passes for both frozen and varied, so the
    // assertion is on distinctness.
    for (const schema of [responses.ActivitySnapshot, wardrobe.LocationOutfitBindingsBody,] as TSchema[]) {
      expect(await distinctOver(schema,),).toBeGreaterThan(100,);
    }
  });

  test("a patternProperties KEY satisfies the pattern the schema names", async () => {
    // A free-form key would fail `Value.Check` against a real pattern, so the
    // key generator must be driven by the pattern itself.
    const schema = t.Object({}, { patternProperties: { "^x-[a-z]+$": t.String(), }, },);
    const samples = await fc.sample(schemaToArbitrary(schema,), { numRuns: 200, seed: 20260101, },);

    expect(samples.every((v,) => Object.keys(v as object,).length > 0),).toBe(true,);
    for (const value of samples) {
      expect(Value.Check(schema, value,),).toBe(true,);
      for (const key of Object.keys(value as object,)) { expect(key,).toMatch(/^x-[a-z]+$/u,); }
    }
  });

  test("maxProperties still bounds a patternProperties map", async () => {
    const schema = t.Object(
      {},
      { patternProperties: { "^(.*)$": t.Integer(), }, maxProperties: 2, },
    );

    for (const value of await checkAllValid(schema, 200,)) {
      expect(Object.keys(value as object,).length,).toBeGreaterThan(0,);
      expect(Object.keys(value as object,).length,).toBeLessThanOrEqual(2,);
    }
  });

  test("a recursive-only patternProperties map emits {} rather than an invalid value", async () => {
    // Same rule as `additionalProperties`: a `$ref` value resolves to
    // `fc.jsonValue()`, whose arrays/numbers/nulls the recursive schema rejects.
    const schema = t.Object({}, { patternProperties: { "^(.*)$": { $ref: "#", }, }, },);
    for (const value of await checkAllValid(schema, 100,)) { expect(value,).toEqual({},); }
  });

  // Generic backstop for the whole FREEZE CLASS, not just the two named shapes:
  // walk real corpus modules and assert every non-closed-set schema varies. A
  // keyword the mapper forgets to read (as it did for `patternProperties`) makes
  // a whole CATEGORY constant at once, so pinning only the reported instances
  // leaves the next unmodelled keyword free to do the same thing again.
  //
  // Closed sets are exempt because a small `enum`/`const` has at most that many
  // distinct values BY DESIGN — flagging one would be a false positive that gets
  // the guard deleted rather than fixed.
  test("no corpus schema freezes to a single value", async () => {
    const modules: Record<string, Record<string, unknown>> = {
      responses,
      wardrobe,
      actors,
      assets,
      chat,
    };

    const frozen: string[] = [];

    for (const [moduleName, exports,] of Object.entries(modules,)) {
      for (const [name, value,] of Object.entries(exports,)) {
        if (!isTypeBoxSchema(value,)) { continue; }
        const node = value as Record<string, unknown>;
        const closed = node["enum"];
        if ("const" in node || (Array.isArray(closed,) && closed.length <= 3)) { continue; }

        const distinct = new Set(
          (await fc.sample(schemaToArbitrary(value,), { numRuns: 50, seed: 20260101, },))
            .map((v,) => JSON.stringify(v,)),
        ).size;

        if (distinct <= 2 && !(distinct === 2 && isClosedLeafSet(node,))) {
          frozen.push(`${moduleName}.${name}`,);
        }
      }
    }

    expect(frozen,).toEqual([],);
  });
});

describe("structural keywords", async () => {
  test("maxProperties caps the generated key count", async () => {
    const schema = t.Object(
      { a: t.Optional(t.String(),), b: t.Optional(t.String(),), c: t.Optional(t.String(),), },
      { maxProperties: 2, },
    );

    for (const value of await checkAllValid(schema, 100,)) {
      expect(Object.keys(value as object,).length,).toBeLessThanOrEqual(2,);
    }
  });

  test("allOf merges into one object shape", async () => {
    const schema = t.Object({ a: t.String(), }, {
      allOf: [{ type: "object", properties: { b: { type: "integer", }, }, required: ["b",], },],
    },);

    for (const value of await checkAllValid(schema, 50,)) {
      expect(Object.keys(value as object,).sort(),).toEqual(["a", "b",],);
    }
  });

  test("a self-referential $ref terminates instead of hanging", async () => {
    const samples = await fc.sample(schemaToArbitrary({ $ref: "#/properties/self", } as unknown as TSchema,), {
      numRuns: 500,
    },);

    expect(samples,).toHaveLength(500,);
    // `fc.anything()` would inject `undefined` here; a JSON value never does.
    expect(samples.some((v,) => v === undefined),).toBe(false,);
  });

  test("an array of $ref items emits the valid empty array", async () => {
    const schema = t.Object({ children: t.Array({ $ref: "T0", } as unknown as TSchema,), },);
    for (const value of await checkAllValid(schema, 200,)) {
      expect((value as { children: unknown[] }).children,).toEqual([],);
    }
  });

  test("an open object with no declared properties emits extra keys", async () => {
    // Regression: `properties` is `{}`, so the declared-key loop emitted nothing
    // and `additionalProperties` was never consulted — every sample was `{}`.
    const schema = t.Object({}, { additionalProperties: t.String(), },);
    const samples = await fc.sample(schemaToArbitrary(schema,), { numRuns: 200, seed: 20260101, },);

    expect(samples.every((v,) => Object.keys(v as object,).length > 0),).toBe(true,);
    expect(new Set(samples.map((v,) => JSON.stringify(v,)),).size,).toBeGreaterThan(50,);
    for (const value of samples) {
      expect(Value.Check(schema, value,),).toBe(true,);
      expect(Object.keys(value as object,).length,).toBeLessThanOrEqual(3,);
    }
  });

  test("the extra-key cap is a bound, and some draws reach it", async () => {
    // `EXTRA_KEYS = 3` is a deliberate breadth choice, not a contract, so this
    // pins the BOUND and its use rather than a magic exact count: a cap of 1
    // would still pass `toBeLessThanOrEqual(3)` but leaves most of the map
    // unexercised, which the `toBe(3)` case below catches.
    const schema = t.Object({}, { additionalProperties: t.String(), },);
    const samples = await fc.sample(schemaToArbitrary(schema,), { numRuns: 300, seed: 20260101, },);

    for (const value of samples) { expect(Object.keys(value as object,).length,).toBeLessThanOrEqual(3,); }
    expect(samples.some((v,) => Object.keys(v as object,).length === 3),).toBe(true,);
  });

  test("an open object stays closed when additionalProperties is false or true", async () => {
    // `false` forbids extras; `true` permits anything, so `{}` is the only value
    // this generator can promise to be valid without a subschema to draw from.
    for (const additionalProperties of [false, true,] as const) {
      const schema = t.Object({}, { additionalProperties, },);
      for (const value of await checkAllValid(schema, 50,)) { expect(value,).toEqual({},); }
    }
  });

  test("maxProperties still caps extra keys, and 0 emits none", async () => {
    const capped = t.Object({}, { additionalProperties: t.String(), maxProperties: 2, },);
    for (const value of await checkAllValid(capped, 200,)) {
      expect(Object.keys(value as object,).length,).toBeLessThanOrEqual(2,);
    }

    const none = t.Object({}, { additionalProperties: t.String(), maxProperties: 0, },);
    for (const value of await checkAllValid(none, 50,)) { expect(value,).toEqual({},); }
  });

  test("maxProperties: 1 still emits one key — the boundary is > 0, not > 1", async () => {
    // Mutation guard: gating on `maxExtra > 1` collapses `maxProperties: 1`
    // back to `{}` — the exact vacuous behaviour this mapper fix removes.
    const schema = t.Object({}, { additionalProperties: t.String(), maxProperties: 1, },);
    const samples = await fc.sample(schemaToArbitrary(schema,), { numRuns: 200, seed: 20260101, },);

    expect(samples.every((v,) => Object.keys(v as object,).length > 0),).toBe(true,);
    for (const value of samples) {
      expect(Value.Check(schema, value,),).toBe(true,);
      expect(Object.keys(value as object,).length,).toBeLessThanOrEqual(1,);
    }
  });

  test("declared properties win over additionalProperties", async () => {
    const schema = t.Object({ a: t.String(), }, { additionalProperties: t.Integer(), },);
    for (const value of await checkAllValid(schema, 200,)) {
      expect(Object.keys(value as object,),).toEqual(["a",],);
    }
  });

  test("a recursive-only additionalProperties emits {} rather than an invalid value", async () => {
    // The `$ref` branch resolves to `fc.jsonValue()`, whose arrays, numbers and
    // nulls the recursive schema REJECTS. Dropping it keeps the test green;
    // keeping it turns a green checkmark red without adding coverage.
    const schema = t.Object({}, { additionalProperties: { $ref: "#", } as unknown as TSchema, },);
    for (const value of await checkAllValid(schema, 100,)) { expect(value,).toEqual({},); }
  });

  test("a recursive map drops the $ref branch but keeps the concrete one", async () => {
    // Mirrors the i18n `TranslationMapSchema`: Union([String, Self]).
    const schema = t.Object({}, {
      additionalProperties: t.Union([t.String(), { $ref: "#", } as unknown as TSchema,],),
    },);

    const samples = await fc.sample(schemaToArbitrary(schema,), { numRuns: 200, seed: 20260101, },);
    expect(samples.every((v,) => Object.keys(v as object,).length > 0),).toBe(true,);
    for (const value of samples) {
      expect(Value.Check(schema, value,),).toBe(true,);
      for (const leaf of Object.values(value as Record<string, unknown>,)) {
        expect(typeof leaf,).toBe("string",);
      }
    }
  });

  test("an unrecognized node still produces samples, never undefined", async () => {
    const samples = await fc.sample(schemaToArbitrary({} as TSchema,), { numRuns: 500, },);
    expect(samples,).toHaveLength(500,);
    expect(samples.some((v,) => v === undefined),).toBe(false,);
  });

  test("an unconstrained required property is never dropped", async () => {
    // Regression: `fc.anything()` yielded `undefined`, which the omit-filter
    // then deleted — a key the schema lists in `required` disappeared.
    const schema = t.Object({ value: t.Any(), },);
    for (const value of await checkAllValid(schema, 500,)) {
      expect(Object.keys(value as object,),).toEqual(["value",],);
    }
  });
});

/** Every numeric leaf equal to `-0` (not merely negative). */
function negativeZeros(value: unknown, found: number[] = [],): number[] {
  if (typeof value === "number") {
    if (Object.is(value, -0,)) { found.push(value,); }
  } else if (Array.isArray(value,)) {
    for (const item of value) { negativeZeros(item, found,); }
  } else if (value !== null && typeof value === "object") {
    for (const item of Object.values(value,)) { negativeZeros(item, found,); }
  }

  return found;
}

describe("JSON round-trip safety", async () => {
  test("no generated number is negative zero", async () => {
    // Regression: `fc.float` emitted `-0`; `JSON.stringify(-0)` is `"0"`, so a
    // parsed round-trip yields `+0` and deep-equality fails.
    const schemas = [t.Number(), t.Number({ minimum: -5, maximum: 5, },), t.Any(), t.Object({ v: t.Number(), },),];
    for (const schema of schemas) {
      const offenders = (await fc.sample(schemaToArbitrary(schema,), { numRuns: 2000, },)).flatMap((v,) =>
        negativeZeros(v,)
      );

      expect(offenders.length,).toBe(0,);
    }
  });

  test("sampled values survive a stringify/parse deep-equality round-trip", async () => {
    const schema = t.Object({ n: t.Number(), s: t.String(), list: t.Array(t.Number(),), },);
    for (const value of await checkAllValid(schema, 500,)) {
      expect(JSON.parse(JSON.stringify(value,),),).toEqual(value,);
    }
  });
});

describe("isJsonRoundTrippable", async () => {
  test("false for t.Date()", async () => {
    expect(isJsonRoundTrippable(t.Date(),),).toBe(false,);
  });

  test("false when a nested property is a date", async () => {
    expect(isJsonRoundTrippable(t.Object({ at: t.Date(), },),),).toBe(false,);
  });

  test("false for a date-time formatted string", async () => {
    expect(isJsonRoundTrippable(t.String({ format: "date-time", },),),).toBe(false,);
  });

  test("true for plain strings, ints, objects and arrays", async () => {
    expect(isJsonRoundTrippable(t.Object({ a: t.String(), b: t.Integer(), },),),).toBe(true,);
    expect(isJsonRoundTrippable(t.Array(t.Integer({ minimum: 0, maximum: 3, },),),),).toBe(true,);
  });
});

describe("isTypeBoxSchema", async () => {
  test("true for schema-shaped values", async () => {
    expect(isTypeBoxSchema(t.String(),),).toBe(true,);
    expect(isTypeBoxSchema(t.Object({ a: t.String(), },),),).toBe(true,);
    expect(isTypeBoxSchema({ enum: ["a",], },),).toBe(true,);
    expect(isTypeBoxSchema({ const: 1, },),).toBe(true,);
    expect(isTypeBoxSchema({ anyOf: [{ type: "string", },], },),).toBe(true,);
    expect(isTypeBoxSchema({ oneOf: [{ type: "string", },], },),).toBe(true,);
    expect(isTypeBoxSchema({ allOf: [{ type: "object", },], },),).toBe(true,);
  });

  test("false for functions, classes, primitives, arrays and undefined", async () => {
    expect(isTypeBoxSchema(undefined,),).toBe(false,);
    expect(isTypeBoxSchema(null,),).toBe(false,);
    expect(isTypeBoxSchema(42,),).toBe(false,);
    expect(isTypeBoxSchema("string",),).toBe(false,);
    expect(isTypeBoxSchema(true,),).toBe(false,);
    expect(isTypeBoxSchema([],),).toBe(false,);
    expect(isTypeBoxSchema(() => 1),).toBe(false,);
    expect(isTypeBoxSchema(class Schema {},),).toBe(false,);
    expect(isTypeBoxSchema({},),).toBe(false,);
  });
});

describe("determinism", async () => {
  test("a fixed seed reproduces the same samples", async () => {
    // The 2-arity form re-randomizes; `{ seed, numRuns }` is the seeded form.
    const schema = t.Object({ a: t.String({ minLength: 2, maxLength: 6, },), b: t.Integer(), },);
    const first = await fc.sample(schemaToArbitrary(schema,), { seed: 1234, numRuns: 25, },);
    expect(await fc.sample(schemaToArbitrary(schema,), { seed: 1234, numRuns: 25, },),).toEqual(first,);
  });
});
