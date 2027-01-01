// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// packages/core/src/config/load/upgrade-merge.test.ts — missing-key config merges.

import { describe, expect, test, } from "bun:test";
import {
  appendMissingYamlKeys,
  CONFIG_KEY_MIGRATIONS,
  fillMissingConfigPaths,
  mergeMissingConfigKeys,
  readConfigPath,
  UPGRADE_COMMENT_MARKER,
} from "./upgrade-merge";

function addedValues(defaults: object, paths: readonly string[],): Record<string, unknown> {
  const added: Record<string, unknown> = {};
  for (const path of paths) {
    const value = readConfigPath(defaults, path,);
    if (value.found) { added[path] = value.value; }
  }

  return added;
}

describe("mergeMissingConfigKeys", () => {
  test("adds missing deep keys without overwriting user values", () => {
    const defaults = {
      nsfw: { piiSecret: "default", reporterHashSecret: "hash", },
      server: { port: 3000, host: "localhost", },
    };

    const existing = { server: { port: 8080, }, nsfw: { piiSecret: "user", }, };
    const before = structuredClone(existing,);
    const { merged, addedKeys, } = mergeMissingConfigKeys({ defaults, existing, },);

    expect(addedKeys,).toEqual(["nsfw.reporterHashSecret", "server.host",],);
    expect(readConfigPath(merged, "server.port",).value,).toBe(8080,);
    expect(readConfigPath(merged, "server.host",).value,).toBe("localhost",);
    expect(readConfigPath(merged, "nsfw.piiSecret",).value,).toBe("user",);
    expect(readConfigPath(merged, "nsfw.reporterHashSecret",).value,).toBe("hash",);
    expect(existing,).toEqual(before,);
    expect(defaults.nsfw.piiSecret,).toBe("default",);
  });

  test("no-ops when every current key is present", () => {
    const existing = { server: { port: 8080, host: "example", }, };
    const { merged, addedKeys, } = mergeMissingConfigKeys({
      defaults: { server: { port: 3000, host: "localhost", }, },
      existing,
    },);

    expect(addedKeys,).toEqual([],);
    expect(merged,).toEqual(existing,);
    expect(merged,).not.toBe(existing,);
  });

  test("applies an explicit migration before adding defaults", () => {
    const existing = { server: { httpPort: 9000, }, };
    const { merged, addedKeys, } = mergeMissingConfigKeys({
      defaults: { server: { port: 3000, }, },
      existing,
      migrations: { "server.httpPort": "server.port", },
    },);

    expect(merged,).toEqual({ server: { port: 9000, }, },);
    expect(addedKeys,).toEqual(["server.port",],);
    expect(Object.keys(CONFIG_KEY_MIGRATIONS,),).toEqual([],);
  });

  test("leaves unknown keys and whole arrays untouched", () => {
    const defaults = { server: { port: 3000, }, generation: { providers: { sd: [], }, }, };
    const existing = {
      server: { port: 1, },
      custom: { operatorKey: "keep", },
      generation: { providers: { sd: ["mine",], }, },
    };

    const { merged, addedKeys, } = mergeMissingConfigKeys({ defaults, existing, },);
    expect(addedKeys,).toEqual([],);
    expect(readConfigPath(merged, "custom.operatorKey",).value,).toBe("keep",);
    expect(readConfigPath(merged, "generation.providers.sd",).value,).toEqual(["mine",],);
  });
});

describe("appendMissingYamlKeys", () => {
  test("inserts nested keys while keeping comments and existing lines byte-identical", () => {
    const original = [
      "# operator comment - keep me",
      "server:",
      "  port: 8080 # inline comment",
      "nsfw:",
      '  piiSecret: "user-value"',
      "  # trailing note",
      "",
    ].join("\n",);

    const added = {
      "nsfw.reporterHashSecret": "new-hash",
      "server.host": "localhost",
      "observability.telemetry.piiSecret": "new-secret",
    };

    const result = appendMissingYamlKeys({ original, added, },);

    for (const line of original.split("\n",)) {
      if (line !== "") { expect(result,).toContain(line,); }
    }

    expect(result.startsWith("# operator comment - keep me\n",),).toBe(true,);
    expect(result,).toContain(UPGRADE_COMMENT_MARKER,);
    type ParsedUpgrade = Record<
      string,
      {
        port?: number;
        host?: string;
        piiSecret?: string;
        reporterHashSecret?: string;
        telemetry?: { piiSecret?: string };
      }
    >;
    const parsed = Bun.YAML.parse(result,) as ParsedUpgrade;
    expect(parsed.server?.port,).toBe(8080,);
    expect(parsed.server?.host,).toBe("localhost",);
    expect(parsed.nsfw?.piiSecret,).toBe("user-value",);
    expect(parsed.nsfw?.reporterHashSecret,).toBe("new-hash",);
    expect(parsed.observability?.telemetry?.piiSecret,).toBe("new-secret",);
  });

  test("preserves a file without a trailing newline", () => {
    const original = 'nsfw:\n  piiSecret: "user-value"';
    const result = appendMissingYamlKeys({ original, added: { "nsfw.reporterHashSecret": "hash", }, },);
    expect(result,).toContain('  piiSecret: "user-value"',);
    expect(result,).not.toMatch(/\n\n$/,);
    const parsed = Bun.YAML.parse(result,) as { nsfw: { reporterHashSecret: string } };
    expect(parsed.nsfw.reporterHashSecret,).toBe("hash",);
  });
});

describe("readConfigPath and fillMissingConfigPaths", () => {
  test("reads missing paths without inventing values and fills only absent ones", () => {
    const source = { nsfw: { piiSecret: "generated", }, };
    const target = { nsfw: { piiSecret: "env", }, server: { port: 1, }, };
    expect(readConfigPath(source, "nsfw.missing",).found,).toBe(false,);
    const filled = fillMissingConfigPaths({ target, source, paths: ["nsfw.piiSecret", "nsfw.missing",], },);
    expect(readConfigPath(filled, "nsfw.piiSecret",).value,).toBe("env",);
    expect(readConfigPath(filled, "nsfw.missing",).found,).toBe(false,);
    expect(target.nsfw.piiSecret,).toBe("env",);
  });

  test("merge result feeds the YAML appender", () => {
    const defaults = { nsfw: { piiSecret: "default", reporterHashSecret: "hash", }, };
    const existing = { nsfw: { piiSecret: "user", }, };
    const { addedKeys, merged, } = mergeMissingConfigKeys({ defaults, existing, },);
    const result = appendMissingYamlKeys({
      original: 'nsfw:\n  piiSecret: "user"\n',
      added: addedValues(merged, addedKeys,),
    },);

    expect(result,).toContain("  reporterHashSecret: hash",);
  });
});
