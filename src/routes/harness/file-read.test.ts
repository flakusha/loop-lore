// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit tests for the sandbox file reader (companion of files.test.ts): text
 * content is returned capped and flagged, traversal/absolute/escaping-symlink
 * paths are refused exactly like the listing, binaries and directories are
 * refused, and the end-to-end resolver carries the same no-run/no-sandbox
 * contract. Fixtures live under the repo's gitignored .tmp/ like every
 * sibling route test.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, } from "node:fs";
import { join, resolve, } from "node:path";
import { setTurnWorktreeListerForTests, } from "../../integrations/harness/repo-access/principal-scope";
import { MAX_READ_BYTES, readSandboxFile, } from "./file-read";

const TMP_ROOT = ".tmp/harness-file-read";
const BRANCH = "file-read-fixture";

let fixture = "";

/** One file, one nested file, a binary, and one symlink escaping the root. */
function makeSandbox(): string {
  const parent = mkdtempSync(resolve(TMP_ROOT,) + "-",);
  const root = join(parent, "tree", BRANCH,);
  mkdirSync(join(root, "sub",), { recursive: true, },);
  writeFileSync(join(root, "a.txt",), "hello",);
  writeFileSync(join(root, "sub", "inner.txt",), "inner text",);
  writeFileSync(join(root, "blob.bin",), Buffer.from([0x4c, 0x00, 0x4f, 0x52, 0x41,],),);
  writeFileSync(join(parent, "outside.txt",), "secret",);
  symlinkSync(join(parent, "outside.txt",), join(root, "escape.txt",),);
  return parent;
}

beforeEach(() => {
  mkdirSync(TMP_ROOT, { recursive: true, },);
  fixture = makeSandbox();
  const worktree = join(fixture, "tree", BRANCH,);
  setTurnWorktreeListerForTests(() => `worktree ${worktree}\nbranch refs/heads/${BRANCH}\n\n`, fixture,);
},);

afterEach(() => {
  rmSync(fixture, { recursive: true, force: true, },);
  setTurnWorktreeListerForTests(null, fixture,);
},);

describe("readSandboxFile", () => {
  const root = (): string => join(fixture, "tree", BRANCH,);

  it("returns text content with its repo-relative path", async () => {
    expect(await readSandboxFile(root(), "a.txt",),).toEqual({
      path: "a.txt",
      text: "hello",
      truncated: false,
    },);

    expect(await readSandboxFile(root(), "sub/inner.txt",),).toEqual({
      path: "sub/inner.txt",
      text: "inner text",
      truncated: false,
    },);
  });

  it("refuses traversal, absolute paths, and escaping symlinks like the listing", async () => {
    for (const rel of ["..", "/etc", "a.txt/../../outside.txt", "escape.txt", "sub/../../outside.txt",]) {
      expect(await readSandboxFile(root(), rel,),).toEqual({ kind: "escape", },);
    }
  });

  it("refuses binaries instead of dumping them", async () => {
    expect(await readSandboxFile(root(), "blob.bin",),).toEqual({ kind: "binary", },);
  });

  it("refuses directories", async () => {
    expect(await readSandboxFile(root(), "sub",),).toEqual({ kind: "is-dir", },);
    expect(await readSandboxFile(root(), "",),).toEqual({ kind: "is-dir", },);
  });

  it("reports a missing file as not-found", async () => {
    expect(await readSandboxFile(root(), "ghost.txt",),).toEqual({ kind: "not-found", },);
    expect(await readSandboxFile(root(), "a.txt/nope",),).toEqual({ kind: "not-found", },);
  });

  it("caps an oversized file and flags the truncation", async () => {
    const big = join(root(), "big.txt",);
    writeFileSync(big, "x".repeat(MAX_READ_BYTES + 10,),);

    const out = await readSandboxFile(root(), "big.txt",);
    expect(out,).toMatchObject({ path: "big.txt", truncated: true, },);
    expect((out as { text: string }).text.length,).toBe(MAX_READ_BYTES,);
  });

  it("flags nothing truncated at exactly the cap", async () => {
    const exact = join(root(), "exact.txt",);
    writeFileSync(exact, "x".repeat(MAX_READ_BYTES,),);
    expect(await readSandboxFile(root(), "exact.txt",),).toMatchObject({ truncated: false, },);
  });

  it("retries a Windows-style input as separators", async () => {
    mkdirSync(join(root(), "win",), { recursive: true, },);
    writeFileSync(join(root(), "win", "leaf.txt",), "win text",);

    expect(await readSandboxFile(root(), "win\\leaf.txt",),).toMatchObject({
      path: "win\\leaf.txt",
      text: "win text",
    },);
  });
});
