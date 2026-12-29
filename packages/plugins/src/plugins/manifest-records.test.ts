// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct behavioural tests for the shape-only manifest record checks.
 *
 * RESOURCE CONTRACT (parallel-safe): pure checks on local values — no DB,
 * no network, no fs, no process/global mutation.
 */
import { describe, expect, test, } from "bun:test";
import {
  asSandboxDeclaredToolIds,
  checkEntrypoints,
  checkInstallSource,
  checkSandboxDeclarations,
  checkUpdateNotice,
  isOneOf,
} from "./manifest-records";
import { PLUGIN_CAPABILITIES, } from "./types";

const KNOWN_ORIGINS = ["core", "community", "local",] as const;

describe("isOneOf", () => {
  test("accepts a string present in the vocabulary", () => {
    expect(isOneOf(["core", "community",], "core",),).toBe(true,);
    expect(isOneOf(PLUGIN_CAPABILITIES, "promptInterceptors",),).toBe(true,);
  });

  test("rejects a string outside the vocabulary and an empty vocabulary", () => {
    expect(isOneOf(["core", "community",], "local",),).toBe(false,);
    expect(isOneOf(["core",], "Core",),).toBe(false,);
    expect(isOneOf([], "core",),).toBe(false,);
  });

  test("rejects every non-string value", () => {
    for (const value of [undefined, null, 0, 1, true, false, {}, ["core",],]) {
      expect(isOneOf(["core",], value,),).toBe(false,);
    }
  });
});

describe("checkEntrypoints", () => {
  test("undefined is a no-op", () => {
    const errors: string[] = [];
    checkEntrypoints(undefined, errors,);
    expect(errors,).toEqual([],);
  });

  test("accepts every known capability with a non-empty path", () => {
    const errors: string[] = [];
    checkEntrypoints(
      PLUGIN_CAPABILITIES.map((capability,) => ({ capability, path: `./${capability}.ts`, }),),
      errors,
    );
    expect(errors,).toEqual([],);
  });

  test("rejects non-array values with one exact error", () => {
    for (const value of [null, {}, "routes", 7, true,]) {
      const errors: string[] = [];
      checkEntrypoints(value, errors,);
      expect(errors,).toEqual(["entrypoints must be an array",],);
    }
  });

  test("rejects non-object items by index", () => {
    const errors: string[] = [];
    checkEntrypoints([null, "routes", 3, undefined,], errors,);
    expect(errors,).toEqual([
      "entrypoints[0] must be an object",
      "entrypoints[1] must be an object",
      "entrypoints[2] must be an object",
      "entrypoints[3] must be an object",
    ],);
  });

  test("rejects an unknown capability with the exact message", () => {
    const errors: string[] = [];
    checkEntrypoints([{ capability: "unknownCapability", path: "./migrate.ts", },], errors,);
    expect(errors,).toEqual([
      "entrypoints[0].capability must be a known PluginCapability",
    ],);
  });

  test("rejects missing, empty and non-string paths", () => {
    const errors: string[] = [];
    checkEntrypoints([
      { capability: "tools", },
      { capability: "tools", path: "", },
      { capability: "tools", path: 42, },
      { capability: "tools", path: "./ok.ts", },
    ], errors,);
    expect(errors,).toEqual([
      "entrypoints[0].path must be a non-empty string",
      "entrypoints[1].path must be a non-empty string",
      "entrypoints[2].path must be a non-empty string",
    ],);
  });

  test("aggregates capability, path and item errors in order", () => {
    const errors: string[] = [];
    checkEntrypoints([
      { capability: "unknown", path: "", },
      null,
      { capability: "routes", path: "./route.ts", },
      { capability: "promptInterceptors", },
    ], errors,);
    expect(errors,).toEqual([
      "entrypoints[0].capability must be a known PluginCapability",
      "entrypoints[0].path must be a non-empty string",
      "entrypoints[1] must be an object",
      "entrypoints[3].path must be a non-empty string",
    ],);
  });
});

describe("checkInstallSource", () => {
  test("undefined is a no-op", () => {
    const errors: string[] = [];
    checkInstallSource(undefined, errors,);
    expect(errors,).toEqual([],);
  });

  test("accepts each known origin with a non-empty source", () => {
    const errors: string[] = [];
    for (const origin of KNOWN_ORIGINS) {
      checkInstallSource({ origin, source: "marketplace:demo", }, errors,);
    }
    expect(errors,).toEqual([],);
  });

  test("rejects null and primitive values", () => {
    for (const value of [null, "core", 7, false,]) {
      const errors: string[] = [];
      checkInstallSource(value, errors,);
      expect(errors,).toEqual(["installSource must be an object",],);
    }
  });

  test("treats an array as an object with missing origin and source fields", () => {
    const errors: string[] = [];
    checkInstallSource([], errors,);
    expect(errors,).toEqual([
      "installSource.origin must be core, community or local",
      "installSource.source must be a non-empty string",
    ],);
  });

  test("rejects unknown or non-string origins", () => {
    for (const origin of ["Core", "marketplace", 1, undefined,]) {
      const errors: string[] = [];
      checkInstallSource({ origin, source: "bundle", }, errors,);
      expect(errors,).toEqual(["installSource.origin must be core, community or local",],);
    }
  });

  test("rejects missing, empty and non-string sources", () => {
    for (const source of ["", 42, undefined,]) {
      const errors: string[] = [];
      checkInstallSource({ origin: "local", source, }, errors,);
      expect(errors,).toEqual(["installSource.source must be a non-empty string",],);
    }
  });

  test("aggregates origin and source errors", () => {
    const errors: string[] = [];
    checkInstallSource({ origin: "unknown", source: "", }, errors,);
    expect(errors,).toEqual([
      "installSource.origin must be core, community or local",
      "installSource.source must be a non-empty string",
    ],);
  });
});

describe("checkUpdateNotice", () => {
  test("undefined is a no-op", () => {
    const errors: string[] = [];
    checkUpdateNotice(undefined, errors,);
    expect(errors,).toEqual([],);
  });

  test("accepts a non-empty version string", () => {
    const errors: string[] = [];
    checkUpdateNotice({ version: "2.3.0", }, errors,);
    expect(errors,).toEqual([],);
  });

  test("rejects null and primitive values", () => {
    for (const value of [null, "2.0.0", 2, true,]) {
      const errors: string[] = [];
      checkUpdateNotice(value, errors,);
      expect(errors,).toEqual(["updateNotice must be an object",],);
    }
  });

  test("treats an array as an object with a missing version field", () => {
    const errors: string[] = [];
    checkUpdateNotice([], errors,);
    expect(errors,).toEqual(["updateNotice.version must be a non-empty string",],);
  });

  test("rejects missing, empty and non-string versions", () => {
    for (const version of ["", 2, undefined,]) {
      const errors: string[] = [];
      checkUpdateNotice({ version, }, errors,);
      expect(errors,).toEqual(["updateNotice.version must be a non-empty string",],);
    }
  });
});

describe("asSandboxDeclaredToolIds", () => {
  test("returns undefined for non-arrays and empty arrays", () => {
    for (const value of [undefined, null, "tool", 42, true, {}, "", [],]) {
      expect(asSandboxDeclaredToolIds(value,),).toBeUndefined();
    }
  });

  test("returns a frozen array of unique strings in input order", () => {
    const ids = asSandboxDeclaredToolIds(["zeta", "alpha", "mid",],);
    expect(ids,).toEqual(["zeta", "alpha", "mid",],);
    expect(Object.isFrozen(ids,),).toBe(true,);
  });

  test("rejects empty strings and non-string items", () => {
    for (const value of [
      ["",],
      ["ok", "",],
      ["ok", null,],
      ["ok", 7,],
      [undefined,],
      [{},],
      [["nested",],],
    ]) {
      expect(asSandboxDeclaredToolIds(value,),).toBeUndefined();
    }
  });

  test("rejects duplicate tool ids", () => {
    expect(asSandboxDeclaredToolIds(["read", "read",],),).toBeUndefined();
    expect(asSandboxDeclaredToolIds(["read", "write", "read",],),).toBeUndefined();
  });
});

describe("checkSandboxDeclarations", () => {
  const TOOLS_ERROR = "sandbox.tools must be an array of unique non-empty strings";

  test("undefined and objects without tools produce no errors", () => {
    for (const value of [undefined, {}, { tools: undefined, }, { other: 1, },]) {
      const errors: string[] = [];
      checkSandboxDeclarations(value, errors,);
      expect(errors,).toEqual([],);
    }
  });

  test("accepts valid unique non-empty tool ids", () => {
    const errors: string[] = [];
    checkSandboxDeclarations({ tools: ["alpha", "beta",], }, errors,);
    expect(errors,).toEqual([],);
  });

  test("rejects null, arrays and primitives as the sandbox object", () => {
    for (const value of [null, [], "sandbox", 3, false,]) {
      const errors: string[] = [];
      checkSandboxDeclarations(value, errors,);
      expect(errors,).toEqual(["sandbox must be an object",],);
    }
  });

  test("rejects malformed tools with the exact error", () => {
    for (const tools of [
      [],
      [""],
      ["a", "a",],
      ["a", 1,],
      [null,],
      "alpha",
      { alpha: true, },
      null,
      12,
    ]) {
      const errors: string[] = [];
      checkSandboxDeclarations({ tools, }, errors,);
      expect(errors,).toEqual([TOOLS_ERROR,],);
    }
  });

  test("appends to pre-existing errors without replacing them", () => {
    const errors = ["prior",];
    checkSandboxDeclarations({ tools: ["dup", "dup",], }, errors,);
    expect(errors,).toEqual(["prior", TOOLS_ERROR,],);
  });
});
