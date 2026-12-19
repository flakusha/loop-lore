// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * src/config/toml-schema.ts — the TOML-optimized JSON Schema, as a value.
 *
 * The schema a TOML language server (Taplo, Even Better TOML, Tombi)
 * validates a config file against: the base config JSON Schema with
 * array-of-tables hints, full array item definitions and TOML examples.
 *
 * `generate-toml-schema.ts` writes this value to
 * `schemas/loop-lore-config.toml.schema.json`; the schema gate compares the
 * committed file against it, so an enum change in the config schema cannot
 * escape the editor-facing schema.
 */

import { jsonSchema, } from "./schema-class";

/** A JSON Schema node. */
type JSONSchema = Record<string, unknown>;

/**
 * Annotate array schemas with TOML-specific hints.
 *
 * TOML language servers use these to provide correct autocompletion:
 * - Array of scalars → `items: { type: "string" }` etc.
 * - Array of objects (array-of-tables `[[key]]`) → full items schema
 * @param schema
 * @returns JSONSchema
 */
function annotateForToml(schema: JSONSchema,): JSONSchema {
  const result: JSONSchema = { ...schema, };

  if (typeof result.properties !== "object" || result.properties === null) {
    return annotateNested(result,);
  }

  for (const [key, propSchema,] of Object.entries(result.properties as Record<string, JSONSchema>,)) {
    if (typeof propSchema !== "object" || propSchema === null) { continue; }

    (result.properties as Record<string, JSONSchema>)[key] = annotateForToml(propSchema,);

    // Add TOML array-of-tables hint for arrays of objects
    const items = propSchema.items as JSONSchema | undefined;
    if (propSchema.type === "array" && items?.type === "object") {
      (result.properties as Record<string, JSONSchema>)[key] = {
        ...propSchema,
        "x-toml-kind": "array-of-tables",
      };
    }
  }

  return result;
}

/**
 * Annotate nested items and additionalProperties in a schema node.
 * @param schema
 * @returns void
 */
function annotateNested(schema: JSONSchema,): JSONSchema {
  const result: JSONSchema = { ...schema, };

  if (result.type === "array" && typeof result.items === "object" && result.items !== null) {
    result.items = annotateForToml(result.items as JSONSchema,);
  }

  if (typeof result.additionalProperties === "object" && result.additionalProperties !== null) {
    result.additionalProperties = annotateForToml(result.additionalProperties as JSONSchema,);
  }

  return result;
}

/**
 * Ensure all array types have items definitions.
 * TOML LSP needs items to provide autocompletion.
 * @param schema
 * @returns void
 */
function ensureArrayItems(schema: JSONSchema,): JSONSchema {
  const result: JSONSchema = { ...schema, };

  if (result.type === "array" && !result.items) {
    result.items = { type: "string", };
  }

  if (typeof result.properties === "object" && result.properties !== null) {
    for (const [key, propSchema,] of Object.entries(result.properties as Record<string, JSONSchema>,)) {
      if (typeof propSchema === "object" && propSchema !== null) {
        (result.properties as Record<string, JSONSchema>)[key] = ensureArrayItems(propSchema,);
      }
    }
  }

  if (result.type === "array" && typeof result.items === "object" && result.items !== null) {
    result.items = ensureArrayItems(result.items as JSONSchema,);
  }

  if (typeof result.additionalProperties === "object" && result.additionalProperties !== null) {
    result.additionalProperties = ensureArrayItems(result.additionalProperties as JSONSchema,);
  }

  return result;
}

/**
 * The TOML-optimized JSON Schema.
 * @returns the schema a TOML language server validates a config file against
 */
export function tomlSchema(): JSONSchema {
  // Start from the base JSON Schema
  const baseSchema = jsonSchema();

  // Apply TOML optimizations
  let schema = ensureArrayItems(baseSchema,);
  schema = annotateForToml(schema,);

  // Update metadata for TOML-specific schema
  schema.$id = "./schemas/loop-lore-config.toml.schema.json";
  schema.title = "loop-lore Config (TOML-optimized)";
  schema.description = "JSON Schema optimized for TOML language servers (Taplo, Even Better TOML, Tombi)." +
    " Reference from config.toml via $schema key.";

  return schema;
}
