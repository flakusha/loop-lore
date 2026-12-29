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
  test("returns a frozen snapshot of unique non-empty ids", () => {
    const input = ["read", "write",];
    const ids = asSandboxDeclaredToolIds(input,);
    expect(ids,).toEqual(["read", "write",],);
    expect(Object.isFrozen(ids,),).toBe(true,);
    input.push("extra",);
    expect(ids,).toEqual(["read", "write",],);
  });

  test("rejects non-arrays, empty arrays, blank items and duplicates", () => {
    for (const value of [undefined, "read", 42, {},]) {
      expect(asSandboxDeclaredToolIds(value,),).toBeUndefined();
    }
    expect(asSandboxDeclaredToolIds([],),).toBeUndefined();
    expect(asSandboxDeclaredToolIds(["",],),).toBeUndefined();
    expect(asSandboxDeclaredToolIds([42,],),).toBeUndefined();
    expect(asSandboxDeclaredToolIds(["read", "read",],),).toBeUndefined();
  });
});

describe("checkSandboxDeclarations", () => {
  test("undefined and a valid sandbox object are no-ops", () => {
    const errors: string[] = [];
    checkSandboxDeclarations(undefined, errors,);
    checkSandboxDeclarations({ tools: ["read", "write",], }, errors,);
    expect(errors,).toEqual([],);
  });

  test("rejects null, arrays and primitive sandbox values", () => {
    for (const value of [null, "sandbox", 7, [],]) {
      const errors: string[] = [];
      checkSandboxDeclarations(value, errors,);
      expect(errors,).toEqual(["sandbox must be an object",],);
    }
  });

  test("accepts an absent tools key and rejects malformed tools declarations", () => {
    const absent: string[] = [];
    checkSandboxDeclarations({}, absent,);
    expect(absent,).toEqual([],);

    for (const tools of [["read", ""], ["read", "read"], "read", [],]) {
      const errors: string[] = [];
      checkSandboxDeclarations({ tools, }, errors,);
      expect(errors,).toEqual(["sandbox.tools must be an array of unique non-empty strings",],);
    }
  });
});
