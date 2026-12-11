#!/usr/bin/env bun
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// scripts/fix-schemas.ts — Regenerate all generated schema files
//
// Writes:
//   - schemas/loop-lore-config.schema.json
//   - schemas/loop-lore-config.toml.schema.json
//   - schemas/env-map.snapshot.json

import { mkdirSync, writeFileSync, } from "node:fs";
import { dirname, resolve, } from "node:path";
import { fileURLToPath, } from "node:url";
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
