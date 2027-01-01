// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/generate-domain-schemas.ts — Generate JSON Schema for each domain config
//
// Usage: bun run src/config/generate-domain-schemas.ts
// Outputs: schemas/config.<domain>.schema.json for each domain
//
// Each domain schema is a subset of the full ConfigSchema.

import { mkdirSync, writeFileSync, } from "node:fs";
import { dirname, resolve, } from "node:path";
import { fileURLToPath, } from "node:url";
import { createLogger, } from "../logger";
import { safeJsonStringify, } from "../utils/safe-json";
import { jsonSchema, } from "./schema-class";

const __dirname = dirname(fileURLToPath(import.meta.url,),);

// Domain definitions: maps domain name to the config path(s) it covers.
// Exclusions (documented):
//   - ageGate: bundled into the `auth` domain (auth + ageGate).
//   - testing: dev/test-only optional section; no published domain schema.
// Every other top-level Config section has an entry below.
const DOMAINS: Record<string, string[]> = {
  server: ["server",],
  database: ["db",],
  assets: ["assets",],
  assistant: ["assistant",],
  logging: ["logging",],
  tui: ["tui",],
  docs: ["docs",],
  auth: ["auth", "ageGate",],
  messages: ["messages",],
  mcp: ["mcp",],
  nsfw: ["nsfw",],
  observability: ["observability",],
  hooks: ["hooks",],
  idempotency: ["idempotency",],
  generation: ["generation",],
  integrations: ["integrations",],
  byokey: ["byoKey",],
  encryption: ["encryption",],
  headers: ["headers",],
  dynamicResponse: ["dynamicResponse",],
  frontend: ["frontend",],
  federation: ["federation",],
  features: ["features",],
  seeding: ["seeding",],
  templates: ["templates",],
  characters: ["characters",],
  items: ["items",],
  cron: ["cron",],
  harness: ["harness",],
  prompt: ["prompt",],
  plugins: ["plugins",],
  rag: ["rag",],
  web: ["web",],
};

/**
 * Build every mapped domain schema from the current full config schema.
 * Shared with scripts/check-schemas.ts so the gate compares against the
 * generator's own output rather than a second copy of the mapping logic.
 *
 * @returns Map of output file name to deterministic JSON text.
 */
export function buildDomainSchemas(): Map<string, string> {
  const fullSchema = jsonSchema();
  const schemas = new Map<string, string>();

  for (const [domain, paths,] of Object.entries(DOMAINS,)) {
    // Extract domain-specific properties from full schema
    const domainSchema: Record<string, unknown> = {
      $schema: "https://json-schema.org/draft-07/schema#",
      $id: `loop-lore-config.${domain}.schema.json`,
      title: `Loop Lore ${domain.charAt(0,).toUpperCase() + domain.slice(1,)} Config`,
      description: `Domain-specific configuration for ${domain}`,
      type: "object",
      properties: {},
      required: [],
    };

    // Extract properties for this domain
    const fullProperties = fullSchema.properties as Record<string, unknown>;
    const domainProperties: Record<string, unknown> = {};
    const domainRequired: string[] = [];

    for (const path of paths) {
      if (!fullProperties[path]) {
        continue;
      }

      domainProperties[path] = fullProperties[path];
      // Check if required in full schema
      const fullRequired = fullSchema.required as string[] | undefined;
      if (fullRequired?.includes(path,)) {
        domainRequired.push(path,);
      }
    }

    domainSchema.properties = domainProperties;
    if (domainRequired.length > 0) {
      domainSchema.required = domainRequired;
    }

    const result = safeJsonStringify(domainSchema, 2,);
    schemas.set(`config.${domain}.schema.json`, result.ok ? result.value : "{}",);
  }

  return schemas;
}

export function main(outputDir: string = resolve(__dirname, "..", "..", "..", "..", "schemas",),) {
  const log = createLogger({ level: "info", },);
  let generated = 0;

  for (const [fileName, content,] of buildDomainSchemas()) {
    const outputPath = resolve(outputDir, fileName,);
    try {
      mkdirSync(dirname(outputPath,), { recursive: true, },);
      writeFileSync(outputPath, content,);
      log.info(`Generated domain schema: ${outputPath}`,);
      generated++;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error,);
      process.stderr.write(`Failed to write domain schema ${fileName}: ${message}\n`,);
      log.error(`Failed to write domain schema ${fileName}: ${message}`,);
      process.exit(1,);
    }
  }

  log.info(`Generated ${generated} domain schemas`,);
}

// The root entry (src/config/generate-domain-schemas.ts) only re-exports this
// module, so import.meta.main is false there; match either CLI entry by name.
if (/(?:^|\/)generate-domain-schemas\.ts$/.test(process.argv[1] ?? "",)) {
  main();
}
