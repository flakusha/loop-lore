// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * CLI contract for the optique-migrated scripts: generated help and parse
 * errors must keep the exit codes their callers (gates, docs:build) expect.
 * Spawns real processes because `runScript` exits in-process.
 *
 * @module scripts/optique-cli.test
 */
import { describe, expect, test, } from "bun:test";
import { join, } from "node:path";

const ROOT = import.meta.dir + "/..";
const SCRIPTS = [
  ["plan-priority.ts", "Regenerate or verify the generated .plan/priority-matrix.md view.",],
  ["plan-entry-map.ts", "Regenerate or verify the generated .plan/entry-map.md view.",],
  ["check-plan-artifacts.ts", "Verify every generated .plan artifact declared in artifact-spec.md is fresh.",],
  ["build-workflow-api.ts", "Build shipped API-format workflow graphs from operator UI saves.",],
  ["rsi-target-miner.ts", "Rank open backlog tickets as read-only RSI targets.",],
  ["build/split-plan-gen.ts", "Split oversized generated docs/plan-gen pages for the VitePress build.",],
] as const;

function spawn(script: string, ...args: string[]) {
  return Bun.spawnSync([process.execPath, join(ROOT, "scripts", script,), ...args,], { cwd: ROOT, },);
}

for (const [script, brief,] of SCRIPTS) {
  describe(script, () => {
    test("--help exits 0 with the generated brief", () => {
      const proc = spawn(script, "--help",);
      expect(proc.exitCode,).toBe(0,);
      expect(proc.stdout.toString(),).toContain(brief,);
    });

    test("an unknown option exits 1", () => {
      expect(spawn(script, "--no-such-flag",).exitCode,).toBe(1,);
    });
  },);
}

describe("positional and option parsing", () => {
  test("build-workflow-api rejects a missing --out value", () => {
    expect(spawn("build-workflow-api.ts", "--out",).exitCode,).toBe(1,);
  });

  test("rsi-target-miner rejects extra positionals", () => {
    expect(spawn("rsi-target-miner.ts", ".tmp/rsi", "extra",).exitCode,).toBe(1,);
  });

  test("split-plan-gen rejects extra positionals", () => {
    expect(spawn("build/split-plan-gen.ts", "a", "b",).exitCode,).toBe(1,);
  });
});
