// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { readdirSync, readFileSync, } from "node:fs";
import { dirname, resolve, } from "node:path";
import { fileURLToPath, } from "node:url";

import { parseFileContent, } from "../packages/core/src/config/load/parse";
import { collectConfigSurface, renderReport, } from "./check-config-surface-parity.js";

describe("collectConfigSurface", () => {
  test("reports no drift when every list matches the sections", () => {
    const report = collectConfigSurface({
      sections: ["server", "db", "byoKey",],
      loader: ["server", "database", "byokey",],
      generator: ["server", "database", "byokey",],
      yamlExamples: ["server", "database", "byokey",],
      tomlExamples: ["server", "database", "byokey",],
    },);
    expect(report.drift,).toBe(false,);
    expect(report.aliases,).toEqual(["database -> db", "byokey -> byoKey",],);
    expect(report.diffs,).toEqual({
      loader: { missing: [], extra: [], },
      generator: { missing: [], extra: [], },
      yamlExample: { missing: [], extra: [], },
      tomlExample: { missing: [], extra: [], },
    },);
  });

  test("flags loader-only and example-only names as extra", () => {
    const report = collectConfigSurface({
      sections: ["server", "db",],
      loader: ["server", "database", "transport",],
      generator: ["server", "database",],
      yamlExamples: ["server", "database", "battle", "llama-swap",],
      tomlExamples: ["server",],
    },);
    expect(report.drift,).toBe(true,);
    expect(report.diffs.loader,).toEqual({ missing: [], extra: ["transport",], },);
    expect(report.diffs.generator,).toEqual({ missing: [], extra: [], },);
    expect(report.diffs.yamlExample,).toEqual({ missing: [], extra: ["battle", "llama-swap",], },);
    expect(report.diffs.tomlExample,).toEqual({ missing: ["db",], extra: [], },);
  });

  test("sections absent everywhere are reported missing per column", () => {
    const report = collectConfigSurface({
      sections: ["server", "rag", "assistant",],
      loader: ["server",],
      generator: ["server",],
      yamlExamples: [],
      tomlExamples: [],
    },);
    expect(report.diffs.loader.missing.sort(),).toEqual(["assistant", "rag",],);
    expect(report.diffs.generator.missing.sort(),).toEqual(["assistant", "rag",],);
    expect(report.diffs.yamlExample.missing.sort(),).toEqual(["assistant", "rag", "server",],);
  });

  test("table rows cover the union of all names", () => {
    const report = collectConfigSurface({
      sections: ["server",],
      loader: ["server", "transport",],
      generator: [],
      yamlExamples: [],
      tomlExamples: [],
    },);
    expect(report.names,).toEqual(["server", "transport",],);
    expect(report.rows["server"],).toEqual({
      section: true,
      loader: true,
      generator: false,
      yamlExample: false,
      tomlExample: false,
    },);
    expect(report.rows["transport"],).toEqual({
      section: false,
      loader: true,
      generator: false,
      yamlExample: false,
      tomlExample: false,
    },);
  });

  test("renderReport names the drift columns", () => {
    const report = collectConfigSurface({
      sections: ["server", "rag",],
      loader: ["server", "transport",],
      generator: ["server",],
      yamlExamples: [],
      tomlExamples: [],
    },);
    const lines = renderReport(report,);
    expect(lines.some((l,) => l.startsWith("loader: missing (schema sections with no entry): rag",)),).toBe(true,);
    expect(lines.some((l,) => l.startsWith("loader: extra (no schema section): transport",)),).toBe(true,);
    expect(lines,).toContain("drift detected (advisory; run with --strict to fail)",);
  });
});

// Live-surface drift: every Config section must ship per-domain examples in
// both formats, unless explicitly listed here as not-yet-covered. Adding a
// section without examples (or covering an exempt section) fails this test.
const ROOT = resolve(dirname(fileURLToPath(import.meta.url,),), "..",);
/** File-domain aliases, mirroring ALIASES in check-config-surface-parity.ts. */
const FILE_DOMAIN: Record<string, string> = { db: "database", byoKey: "byokey", };
const NO_EXAMPLE_YET = new Set<string>();

function exampleDomains(extension: string,): Set<string> {
  const domains = new Set<string>();
  for (const name of readdirSync(resolve(ROOT, "configs",),)) {
    const match = name.match(/^config\.(.+)\.example\.(yaml|yml|toml)$/,);
    if (match && match[2] === extension) { domains.add(match[1]!,); }
  }
  return domains;
}

function schemaSections(): string[] {
  const text = readFileSync(resolve(ROOT, "packages/core/src/config/schema/config.ts",), "utf8",);
  const body = text.slice(text.indexOf("export interface Config {",),);
  return [...body.slice(0, body.indexOf("\n}",),).matchAll(/^ {2}(\w+)(?:\?)?:/gm,),].map((m,) => m[1]!);
}

describe("per-domain config examples (live surface)", () => {
  test("every Config section has yaml+toml examples or is explicitly exempt", () => {
    const sections = schemaSections();
    const yaml = exampleDomains("yaml",);
    const toml = exampleDomains("toml",);
    const covered = (section: string,): boolean => {
      const domain = FILE_DOMAIN[section] ?? section;
      return yaml.has(domain,) && toml.has(domain,);
    };
    expect(sections.filter((s,) => !covered(s,) && !NO_EXAMPLE_YET.has(s,)),).toEqual([],);
    expect([...NO_EXAMPLE_YET,].filter((s,) => covered(s,) || !sections.includes(s,)),).toEqual([],);
  });

  test("tail sections parse via the loader parser and yaml/toml twins agree", () => {
    for (
      const section of [
        "observability",
        "idempotency",
        "hooks",
        "cron",
        "seeding",
        "federation",
        "testing",
        "assistant",
        "ageGate",
        "web",
        "dynamicResponse",
        "templates",
        "characters",
        "items",
        "frontend",
        "features",
        "integrations",
        "harness",
        "mcp",
        "prompt",
        "plugins",
      ]
    ) {
      const dir = resolve(ROOT, "configs",);
      const yaml = parseFileContent(readFileSync(resolve(dir, `config.${section}.example.yaml`,), "utf8",), "yaml",);
      const toml = parseFileContent(readFileSync(resolve(dir, `config.${section}.example.toml`,), "utf8",), "toml",);
      expect(yaml,).toHaveProperty(section,);
      expect(toml,).toEqual(yaml,);
    }
  });
});
