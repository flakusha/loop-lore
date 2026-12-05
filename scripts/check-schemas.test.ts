// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { buildDomainSchemas, } from "../packages/core/src/config/generate-domain-schemas";
import { envJsonSchema, envMap, jsonSchema, } from "../src/config/schema-class";
import { tomlSchema, } from "../src/config/toml-schema";
import { safeJsonStringify, } from "../src/utils";
import { checkSchemas, } from "./check-schemas.js";

const dirs: string[] = [];

/** Build an isolated schemas directory with every artifact freshly generated. */
function freshSchemasDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "loop-lore-schemas-check-",),);
  dirs.push(dir,);

  const writeJson = (name: string, value: unknown,): void => {
    const result = safeJsonStringify(value, 2,);
    if (!result.ok) {
      throw new Error(`failed to serialize ${name}`,);
    }
    writeFileSync(join(dir, name,), result.value,);
  };

  writeJson("loop-lore-config.schema.json", jsonSchema(),);
  writeJson("env-map.snapshot.json", envMap(),);
  writeJson("env.schema.json", envJsonSchema(),);
  writeJson("loop-lore-config.toml.schema.json", tomlSchema(),);
  for (const [name, content,] of buildDomainSchemas()) {
    writeFileSync(join(dir, name,), content,);
  }

  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0,)) {
    rmSync(dir, { recursive: true, force: true, },);
  }
},);

describe("checkSchemas", () => {
  test("fresh artifacts pass, including every mapped domain schema", () => {
    const dir = freshSchemasDir();
    const domainCount = buildDomainSchemas().size;
    const report = checkSchemas(dir,);

    expect(report.staleFiles,).toEqual([],);
    expect(report.lines.filter((line,) => line.startsWith("OK:",)),).toHaveLength(4 + domainCount,);
    expect(report.lines.some((line,) => line.includes("schemas/config.integrations.schema.json",)),).toBe(true,);
  });

  test("a mutated domain schema fails with its file name and regeneration command", () => {
    const dir = freshSchemasDir();
    const target = join(dir, "config.generation.schema.json",);
    const fresh = readFileSync(target, "utf8",);
    const mutated = fresh.replace(
      '"title": "Loop Lore Generation Config"',
      '"title": "Loop Lore Mutated Config"',
    );
    expect(mutated,).not.toBe(fresh,);
    writeFileSync(target, mutated,);

    const report = checkSchemas(dir,);
    expect(report.staleFiles,).toContain("config.generation.schema.json",);
    const output = report.lines.join("\n",);
    expect(output,).toContain("schemas/config.generation.schema.json",);
    expect(output,).toContain("bun run config:generate-domain-schemas",);
  });

  test("a missing domain schema fails without writing the tracked file", () => {
    const dir = freshSchemasDir();
    const target = join(dir, "config.generation.schema.json",);
    rmSync(target,);

    const report = checkSchemas(dir,);
    expect(report.staleFiles,).toContain("config.generation.schema.json",);
    expect(report.staleDomains,).toContain("config.generation.schema.json",);
    expect(report.lines.join("\n",),).toContain("schemas/config.generation.schema.json",);
    expect(report.lines.join("\n",),).toContain("bun run config:generate-domain-schemas",);
    // The check must not write to the tracked file it is checking.
    expect(existsSync(target,),).toBe(false,);
  });

  test("a missing legacy artifact is still regenerated as before", () => {
    const dir = freshSchemasDir();
    const target = join(dir, "env.schema.json",);
    rmSync(target,);

    const report = checkSchemas(dir,);
    expect(report.staleFiles,).toContain("env.schema.json",);
    expect(report.staleDomains,).not.toContain("env.schema.json",);
    expect(report.lines.join("\n",),).toContain("warn: env schema does not exist - regenerating",);
    // Legacy behavior: the missing file is regenerated in place.
    expect(existsSync(target,),).toBe(true,);
  });

  test("an unmapped generated schema fails instead of being silently ignored", () => {
    const dir = freshSchemasDir();
    writeFileSync(join(dir, "config.orphan.schema.json",), "{}\n",);

    const report = checkSchemas(dir,);
    expect(report.staleFiles,).toContain("config.orphan.schema.json",);
    expect(report.lines.join("\n",),).toContain("add it to DOMAINS",);
  });
});
