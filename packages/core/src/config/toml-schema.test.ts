// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for config/toml-schema.ts — the TOML-optimized JSON Schema a TOML
 * language server validates an operator config file against.
 *
 * Resource contract: the schema is built in memory from the config schema, so
 * the test owns no resource — no file, no network, no shared state.
 */

import { describe, expect, test, } from "bun:test";
import { tomlSchema, } from "./toml-schema";

/** A JSON Schema node. */
type JSONSchema = Record<string, unknown>;

/**
 * Every array node in the schema, at any depth.
 * @param node - the schema node to walk
 * @returns the array nodes below it
 */
function arrayNodes(node: JSONSchema,): JSONSchema[] {
  const found: JSONSchema[] = [];
  const visit = (current: JSONSchema,): void => {
    if (current.type === "array") { found.push(current,); }
    const properties = current.properties as Record<string, JSONSchema> | undefined;
    for (const child of Object.values(properties ?? {},)) { visit(child,); }
    const items = current.items;
    if (items && typeof items === "object") { visit(items as JSONSchema,); }
  };

  visit(node,);

  return found;
}

describe("tomlSchema", () => {
  test("is a JSON Schema for the operator config file", () => {
    const schema = tomlSchema();

    expect(schema.$schema,).toBe("https://json-schema.org/draft/2020-12/schema",);
    expect(Object.keys(schema.properties as Record<string, unknown>,).length,).toBeGreaterThan(0,);
  });

  test("every array carries the item definition a language server needs", () => {
    const arrays = arrayNodes(tomlSchema(),);

    expect(arrays.length,).toBeGreaterThan(0,);
    for (const array of arrays) {
      expect(array.items,).toBeDefined();
    }
  });

  test("an array of objects is marked as an array of tables", () => {
    const arrays = arrayNodes(tomlSchema(),);
    const tables = arrays.filter((array,) => array["x-toml-kind"] === "array-of-tables");

    expect(tables.length,).toBeGreaterThan(0,);
  });
});
