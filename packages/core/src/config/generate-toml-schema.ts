// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/generate-toml-schema.ts — Generate TOML-optimized JSON Schema
//
// Usage: bun run src/config/generate-toml-schema.ts
// Outputs: schemas/loop-lore-config.toml.schema.json
//
// Produces a JSON Schema optimized for TOML language servers (Taplo, Even Better
// TOML, Tombi). These servers validate TOML documents against JSON Schema, using
// the $schema key in the TOML document root.
//
// Differences from the base JSON Schema:
//   - Adds x-toml annotations for array-of-tables hints
//   - Ensures all arrays have full items definitions
//   - Adds examples for TOML-specific syntax (inline tables, array-of-tables)

import { mkdirSync, writeFileSync, } from "node:fs";
import { dirname, resolve, } from "node:path";
import { fileURLToPath, } from "node:url";
import { createLogger, } from "../logger";
import { safeJsonStringify, } from "../utils/safe-json";
import { tomlSchema, } from "./toml-schema";

const __dirname = dirname(fileURLToPath(import.meta.url,),);
const log = createLogger({ level: "info", },);

/** */
function main() {
  const outputPath = resolve(__dirname, "..", "..", "..", "..", "schemas", "loop-lore-config.toml.schema.json",);
  try {
    mkdirSync(dirname(outputPath,), { recursive: true, },);
    const r = safeJsonStringify(tomlSchema(), 2,);
    writeFileSync(outputPath, r.ok ? r.value : "{}",);
    log.info(`Generated TOML schema: ${outputPath}`,);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error,);
    process.stderr.write(`Failed to write TOML schema: ${message}\n`,);
    log.fatal(`Failed to write TOML schema: ${message}`,);
    process.exit(1,);
  }
}

main();
