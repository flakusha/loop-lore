#!/usr/bin/env bun
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// scripts/fix-schemas.ts — Regenerate all generated schema files
//
// Writes:
//   - schemas/loop-lore-config.schema.json
//   - schemas/loop-lore-config.toml.schema.json
//   - schemas/env-map.snapshot.json
//   - schemas/env.schema.json
//   - schemas/config.<domain>.schema.json (domain schemas, via the
//     shared generator in packages/core/src/config/generate-domain-schemas.ts)

import { mkdirSync, writeFileSync, } from "node:fs";
import { dirname, resolve, } from "node:path";
import { fileURLToPath, } from "node:url";
import { buildDomainSchemas, } from "../packages/core/src/config/generate-domain-schemas";
import { envJsonSchema, envMap, jsonSchema, } from "../src/config/schema-class";
import { tomlSchema, } from "../src/config/toml-schema";
import { safeJsonStringify, } from "../src/utils";

const __dirname = dirname(fileURLToPath(import.meta.url,),);
const ROOT = resolve(__dirname, "..",);
const schemasDir = resolve(ROOT, "schemas",);

function toJson(value: unknown,): string {
  const result = safeJsonStringify(value, 2,);
  return result.ok ? result.value : "{}";
}

mkdirSync(schemasDir, { recursive: true, },);

const jsonSchemaPath = resolve(schemasDir, "loop-lore-config.schema.json",);
writeFileSync(jsonSchemaPath, toJson(jsonSchema(),),);
console.log(`Wrote: ${jsonSchemaPath}`,);

const envMapPath = resolve(schemasDir, "env-map.snapshot.json",);
writeFileSync(envMapPath, toJson(envMap(),),);
console.log(`Wrote: ${envMapPath}`,);

const envSchemaPath = resolve(schemasDir, "env.schema.json",);
writeFileSync(envSchemaPath, toJson(envJsonSchema(),),);
console.log(`Wrote: ${envSchemaPath}`,);

const tomlSchemaPath = resolve(schemasDir, "loop-lore-config.toml.schema.json",);
writeFileSync(tomlSchemaPath, toJson(tomlSchema(),),);
console.log(`Wrote: ${tomlSchemaPath}`,);

// Domain schemas: same output the schemas:check gate compares against, so
// fix and check agree on what "up-to-date" means.
for (const [fileName, content,] of buildDomainSchemas()) {
  const outputPath = resolve(schemasDir, fileName,);
  writeFileSync(outputPath, content,);
  console.log(`Wrote: ${outputPath}`,);
}
