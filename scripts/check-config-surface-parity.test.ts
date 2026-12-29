// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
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
