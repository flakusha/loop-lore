// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the frontend-xhtml-allowlist gate.
 *
 * The gate scans x-html bindings in HTML and flags any whose root
 * identifier is outside the audited-safe renderer allowlist.
 *
 * Resource contract:
 * - DISK: each test owns ONE mkdtempSync dir under the repo gitignored
 *   .tmp/ scratch root, so concurrent tests can never collide and no
 *   fixture pollutes the tracked tree.
 * - TEARDOWN: rmSync is in finally and runs BEFORE the caller asserts.
 * - PROCESS: the gate runs in a spawned child, so module state is
 *   per-invocation.
 */
import { describe, expect, test, } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import path from "node:path";

const SCRIPT = path.join(import.meta.dir, "check-frontend-xhtml-allowlist.ts",);
const SCRATCH = path.join(import.meta.dir, "..", ".tmp",);

function runGate(files: Record<string, string>,): { stdout: string; exitCode: number } {
  const dir = mkdtempSync(path.join(SCRATCH, "xhtml-gate-",),);
  try {
    for (const [name, content,] of Object.entries(files,)) {
      writeFileSync(path.join(dir, name,), content,);
    }
    const proc = Bun.spawnSync([process.execPath, SCRIPT, dir,],);
    return { stdout: proc.stdout.toString(), exitCode: proc.exitCode ?? -1, };
  } finally {
    rmSync(dir, { recursive: true, force: true, },);
  }
}

describe("check-frontend-xhtml-allowlist", () => {
  test("passes for an allowlisted call binding", () => {
    const out = runGate({
      "fixture.html": '<div x-html="renderMarkdown(msg.content)"></div>\n',
    },);
    expect(out.exitCode,).toBe(0,);
    expect(out.stdout,).toContain("allowlisted renderers",);
  });

  test("passes for an allowlisted property binding", () => {
    const out = runGate({
      "fixture.html": '<div x-html="previewHtml"></div>\n',
    },);
    expect(out.exitCode,).toBe(0,);
  });

  test("flags a planted out-of-allowlist binding", () => {
    const out = runGate({
      "fixture.html": '<div x-html="userBio"></div>\n',
    },);
    expect(out.exitCode,).toBe(1,);
    expect(out.stdout,).toContain("userBio",);
    expect(out.stdout,).toContain("not in allowlist",);
  });

  test("flags an out-of-allowlist call by root identifier", () => {
    const out = runGate({
      "fixture.html": '<div x-html="sanitize(userInput)"></div>\n',
    },);
    expect(out.exitCode,).toBe(1,);
    expect(out.stdout,).toContain("sanitize",);
  });

  test("flags a single-quoted out-of-allowlist binding", () => {
    const out = runGate({
      "fixture.html": "<div x-html='userBio'></div>\n",
    },);
    expect(out.exitCode,).toBe(1,);
    expect(out.stdout,).toContain("userBio",);
  });

  test("flags an uppercase out-of-allowlist binding", () => {
    const out = runGate({
      "fixture.html": '<div X-HTML="userBio"></div>\n',
    },);
    expect(out.exitCode,).toBe(1,);
    expect(out.stdout,).toContain("userBio",);
  });

  test("flags an empty binding fail-closed", () => {
    const out = runGate({
      "fixture.html": '<div x-html=""></div>\n',
    },);
    expect(out.exitCode,).toBe(1,);
    expect(out.stdout,).toContain("(empty)",);
  });
});
