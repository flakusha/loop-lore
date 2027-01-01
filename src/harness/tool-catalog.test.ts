// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Versioned catalog contract: canonical hashing, reroute 1:1 and the stamp
 * shared with prompt/transcript rows. Pure functions — no env, DB or network.
 */
import { describe, expect, test, } from "bun:test";
import {
  catalogHash,
  rerouteCatalogTool,
  TOOL_CATALOG,
  TOOL_CATALOG_HASH,
  TOOL_CATALOG_METADATA_JSON,
  TOOL_CATALOG_VERSION,
  toolCatalogStamp,
} from "./tool-catalog";
import { TOOL_REGISTRY, } from "./tool-registry";

describe("versioned tool catalog", () => {
  test("one frozen row per registry entry, with schema and executor", () => {
    expect(TOOL_CATALOG.length,).toBe(TOOL_REGISTRY.length,);
    for (const [index, entry,] of TOOL_CATALOG.entries()) {
      expect(entry.name,).toBe(TOOL_REGISTRY[index]!.name,);
      expect(entry.executorId,).toBe(entry.name,);
      expect(entry.description.length,).toBeGreaterThan(0,);
      expect(entry.parameters,).toBeTruthy();
    }
  });

  test("the hash is stable across entry order", () => {
    expect(catalogHash([...TOOL_CATALOG,].reverse(),),).toBe(TOOL_CATALOG_HASH,);
    expect(catalogHash(TOOL_CATALOG,),).toBe(TOOL_CATALOG_HASH,);
  });

  test("renaming or editing an entry changes the hash", () => {
    const renamed = TOOL_CATALOG.map((entry,) => entry.name === "rtk_run" ? { ...entry, name: "rtk.run", } : entry);
    expect(catalogHash(renamed,),).not.toBe(TOOL_CATALOG_HASH,);

    const edited = TOOL_CATALOG.map((entry,) =>
      entry.name === "ctx_call"
        ? { ...entry, parameters: { ...entry.parameters, extra: true, }, }
        : entry
    );

    expect(catalogHash(edited,),).not.toBe(TOOL_CATALOG_HASH,);
  });

  test("reroute is 1:1 for catalog tools and falls back for other tools", () => {
    for (const entry of TOOL_CATALOG) {
      expect(rerouteCatalogTool(entry.name,),).toBe(entry.executorId,);
    }

    expect(rerouteCatalogTool("write_memory_note",),).toBe("write_memory_note",);
  });

  test("the stamp and the metadata document carry the same version and hash", () => {
    const stamp = toolCatalogStamp();
    expect(stamp.tool_catalog_version,).toBe(TOOL_CATALOG_VERSION,);
    expect(stamp.tool_catalog_hash,).toBe(TOOL_CATALOG_HASH,);
    expect(JSON.parse(TOOL_CATALOG_METADATA_JSON,),).toEqual({
      tool_catalog: stamp,
    },);
  });
});
