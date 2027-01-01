// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Behavioural tests for the plan-artifact prelude. All doubles are injected —
 * no real spawn, no writes outside the worktree gitignored .tmp/ scratch.
 */

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import fs from "node:fs";
import { join, } from "node:path";
import { checks, } from "./gate-table.mjs";
import {
  ensurePlanArtifacts,
  PLAN_ARTIFACT_DEPENDENT_GATES,
  PLAN_ARTIFACTS,
} from "./plan-artifacts.mjs";

/** Scratch root inside the repo gitignore — never /tmp. */
function makeScratchRoot(): string {
  return fs.mkdtempSync(join(import.meta.dir, "../../../.tmp/plan-artifacts-test-",),);
}

describe("ensurePlanArtifacts", () => {
  let scratchRoot: string;

  beforeEach(() => {
    scratchRoot = makeScratchRoot();
    fs.mkdirSync(join(scratchRoot, ".plan",), { recursive: true, },);
  },);

  afterEach(() => {
    fs.rmSync(scratchRoot, { recursive: true, force: true, },);
  },);

  function sentinelPaths(): string[] {
    return PLAN_ARTIFACTS.map((relative,) => join(scratchRoot, ".plan", relative,));
  }

  function makeExists(present: Set<string>,) {
    return (absolutePath: string,) => present.has(absolutePath,);
  }

  test("missing sentinel + dependent gate selected: generator runs once with the expected command and the generated line is logged", async () => {
    const calls: string[] = [];
    const lines: string[] = [];
    await ensurePlanArtifacts({
      projectRoot: scratchRoot,
      selectedGateNames: ["plan - matrix",],
      exists: makeExists(new Set(),),
      run: async (command: string,) => {
        calls.push(command,);
        // Materialize the sentinels, as the real generator would.
        for (const p of sentinelPaths()) { fs.writeFileSync(p, "generated",); }
        return { exitCode: 0, output: "", };
      },
      log: (line: string,) => lines.push(line,),
    },);
    expect(calls,).toEqual(["bun run plan:artifacts",],);
    expect(lines,).toHaveLength(1,);
    const line = lines[0];
    expect(
      line.startsWith(
        `plan-artifacts: generated ${PLAN_ARTIFACTS.length} missing artifact(s) via bun run plan:artifacts (`,
      ),
    ).toBe(true,);
    expect(line.endsWith(" ms)",),).toBe(true,);
  });

  test("all sentinels present but stale + dependent gate selected: generator refreshes once", async () => {
    const paths = sentinelPaths();
    for (const p of paths) { fs.writeFileSync(p, "stale",); }
    const calls: string[] = [];
    const lines: string[] = [];
    await ensurePlanArtifacts({
      projectRoot: scratchRoot,
      selectedGateNames: ["plan - artifacts", "plan - matrix",],
      exists: makeExists(new Set(paths,),),
      run: async (command: string,) => {
        calls.push(command,);
        for (const p of paths) { fs.writeFileSync(p, "fresh",); }
        return { exitCode: 0, output: "", };
      },
      log: (line: string,) => lines.push(line,),
    },);
    expect(calls,).toEqual(["bun run plan:artifacts",],);
    expect(lines,).toEqual([
      expect.stringContaining("plan-artifacts: refreshed artifacts via bun run plan:artifacts (",),
    ],);
    for (const p of paths) { expect(fs.readFileSync(p, "utf8",),).toBe("fresh",); }
  });

  test("sentinel missing but no dependent gate selected: generator not run, nothing logged", async () => {
    let ran = false;
    const lines: string[] = [];
    await ensurePlanArtifacts({
      projectRoot: scratchRoot,
      selectedGateNames: ["size - strict", "format - dprint",],
      exists: makeExists(new Set(),),
      run: async () => {
        ran = true;
        return { exitCode: 0, output: "", };
      },
      log: (line: string,) => lines.push(line,),
    },);
    expect(ran,).toBe(false,);
    expect(lines,).toEqual([],);
  });

  test("generator exits non-zero: no throw, warning line with exit code and output tail emitted", async () => {
    const lines: string[] = [];
    await ensurePlanArtifacts({
      projectRoot: scratchRoot,
      selectedGateNames: ["code-map - freshness",],
      exists: makeExists(new Set(),),
      run: async () => ({ exitCode: 3, output: "boom\npartial artifact\n", }),
      log: (line: string,) => lines.push(line,),
    },);
    expect(lines.length,).toBe(2,);
    expect(lines[0],).toContain("WARNING — generation failed (exit 3)",);
    expect(lines[1],).toContain("partial artifact",);
  });

  test("generator throwing is swallowed: no throw, warning line emitted", async () => {
    const lines: string[] = [];
    await ensurePlanArtifacts({
      projectRoot: scratchRoot,
      selectedGateNames: ["md - lint",],
      exists: makeExists(new Set(),),
      run: async () => {
        throw new Error("spawn failed",);
      },
      log: (line: string,) => lines.push(line,),
    },);
    expect(lines.length,).toBe(1,);
    expect(lines[0],).toContain("WARNING — generation failed",);
  });

  test("every exported dependency gate is a real name in the gate table", () => {
    for (const name of PLAN_ARTIFACT_DEPENDENT_GATES) {
      expect(name in checks, `"${name}" must exist in gate-table checks`,).toBe(true,);
    }
  });

  test("partial sentinel set counts as missing: generator runs", async () => {
    const present = new Set([sentinelPaths()[0],],);
    let ran = false;
    const lines: string[] = [];
    await ensurePlanArtifacts({
      projectRoot: scratchRoot,
      selectedGateNames: ["plan - validate",],
      exists: makeExists(present,),
      run: async () => {
        ran = true;
        return { exitCode: 0, output: "", };
      },
      log: (line: string,) => lines.push(line,),
    },);
    expect(ran,).toBe(true,);
    expect(lines[0],).toContain(`generated ${PLAN_ARTIFACTS.length - 1} missing artifact(s)`,);
  });
});
