// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The gate manifest must stay a faithful projection of the registry: every
 * gate present, no duplicates, and the blocking / profile-skippable posture
 * derived from the registry sets — never hand-maintained alongside them.
 */

import { describe, expect, test, } from "bun:test";
import { readFileSync, } from "node:fs";
import { join, } from "node:path";
import { NOOP_OK, } from "./context.mjs";
import { gateByName, gateManifest, gatesInSubset, MANIFEST_PATH, manifestJson, } from "./gate-manifest.mjs";
import { ADVISORY_GATES, DECLARED_CHECKS, DIFF_SCOPE_GATES, PROFILE_SKIPPABLE_GATES, } from "./gate-table.mjs";
import { CARGO_DIFF_GATES, } from "./gates-scope.mjs";

const SCRIPT = join(import.meta.dir, "gate-manifest.mjs",);

describe("gate manifest", () => {
  test("lists every gate in the registry exactly once", () => {
    const entries = gateManifest();
    expect(entries.length,).toBe(Object.keys(DECLARED_CHECKS,).length,);

    const names = entries.map((entry,) => entry.name);
    expect(new Set(names,).size,).toBe(names.length,);
    expect([...names,].sort(),).toEqual(Object.keys(DECLARED_CHECKS,).sort(),);
  });

  test("advisory gates are not blocking", () => {
    for (const entry of gateManifest()) {
      if (ADVISORY_GATES.has(entry.name,)) {
        expect(entry.blocking,).toBe(false,);
      } else {
        expect(entry.blocking,).toBe(true,);
      }
    }
  });

  test("the profile-skippable gate is flagged", () => {
    const entries = gateManifest();
    const browser = entries.find((entry,) => entry.name === "e2e - browser (baseline)");
    expect(browser,).toBeDefined();
    expect(browser?.profileSkippable,).toBe(true,);

    for (const entry of entries) {
      expect(entry.profileSkippable,).toBe(PROFILE_SKIPPABLE_GATES.has(entry.name,),);
    }
  });

  test("the script prints parseable JSON that is identical across two runs", () => {
    const first = Bun.spawnSync(["bun", SCRIPT,],);
    const second = Bun.spawnSync(["bun", SCRIPT,],);
    expect(first.exitCode,).toBe(0,);
    expect(second.exitCode,).toBe(0,);
    expect(first.stdout.toString(),).toBe(second.stdout.toString(),);

    const parsed = JSON.parse(first.stdout.toString(),) as { gates: { name: string }[] };
    expect(parsed.gates.length,).toBe(Object.keys(DECLARED_CHECKS,).length,);
  });

  test("commands mirror the table; placeholders are runtime-built", () => {
    const placeholders = Object.values(DECLARED_CHECKS,).filter((command,) => command === NOOP_OK).length;
    const declared = new Map(Object.entries(DECLARED_CHECKS,),);
    const entries = gateManifest();
    expect(entries.filter((entry,) => entry.runtimeBuilt).length,).toBe(placeholders,);
    for (const entry of entries) {
      if (entry.runtimeBuilt) {
        expect(entry.command,).toBeNull();
      } else {
        expect(entry.command,).toBe(declared.get(entry.name,) ?? null,);
      }
    }
  });

  test("subset membership comes from the package.json check scripts", () => {
    const byName = new Map(gateManifest().map((entry,) => [entry.name, entry.subsets,]),);
    expect(byName.get("typecheck - backend",),).toEqual(["fast", "default", "full",],);
    expect(byName.get("coverage - per-module line %",),).toEqual(["full",],);
    for (const entry of gateManifest()) {
      expect(entry.subsets.at(-1,),).toBe("full",);
    }
    expect(gatesInSubset("full",).length,).toBe(Object.keys(DECLARED_CHECKS,).length,);
    expect(gatesInSubset("fast",).length,).toBe(14,);
    expect(() => gatesInSubset("bogus",)).toThrow();
  });

  test("diff-scope metadata covers the cargo gates and stays in the table", () => {
    const diffScope = new Map(Object.entries(DIFF_SCOPE_GATES,),);
    for (const name of CARGO_DIFF_GATES) {
      expect(diffScope.get(name,),).toBeDefined();
      expect(gateByName(name,)?.diffScope.startsWith("diff-scoped",),).toBe(true,);
    }
    for (const name of Object.keys(DIFF_SCOPE_GATES,)) {
      expect(name in DECLARED_CHECKS,).toBe(true,);
    }
    expect(gateByName("typecheck - backend",)?.diffScope,).toBe("full",);
    expect(gateByName("nope",),).toBeUndefined();
  });

  test("the committed artifact matches a fresh generation (drift check)", () => {
    expect(readFileSync(MANIFEST_PATH, "utf8",),).toBe(manifestJson(),);
    const check = Bun.spawnSync(["bun", SCRIPT, "--check",],);
    expect(check.exitCode,).toBe(0,);
  });

  test("query CLI: --gate and --subset", () => {
    const gate = Bun.spawnSync(["bun", SCRIPT, "--gate", "typecheck - backend",],);
    expect(gate.exitCode,).toBe(0,);
    const entry = JSON.parse(gate.stdout.toString(),) as { name: string; command: string };
    expect(entry.name,).toBe("typecheck - backend",);
    expect(entry.command,).toBe(DECLARED_CHECKS["typecheck - backend"],);

    const unknown = Bun.spawnSync(["bun", SCRIPT, "--gate", "nope",],);
    expect(unknown.exitCode,).not.toBe(0,);

    const subset = Bun.spawnSync(["bun", SCRIPT, "--subset", "fast",],);
    expect(subset.exitCode,).toBe(0,);
    const parsed = JSON.parse(subset.stdout.toString(),) as {
      count: number;
      gates: { name: string; subsets: string[] }[];
    };
    expect(parsed.count,).toBe(parsed.gates.length,);
    for (const item of parsed.gates) {
      expect(item.subsets,).toContain("fast",);
    }

    const bogus = Bun.spawnSync(["bun", SCRIPT, "--subset", "bogus",],);
    expect(bogus.exitCode,).not.toBe(0,);
  });
});
