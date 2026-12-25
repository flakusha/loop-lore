// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * worktree-disk.test.ts — bounded disk sum: exact bytes, `.git` skip,
 * symlink non-following, caps and fail-soft nulls. Parallel-safe:
 * unique mkdtemp roots under the repo scratch dir, removed in afterAll.
 */
import { afterAll, beforeAll, describe, expect, it, } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile, } from "node:fs/promises";
import { join, } from "node:path";
import { appTmpRoot, } from "../test-utils/tmp-root";
import { sumWorktreeDiskBytes, WORKTREE_DISK_MAX_ENTRIES, } from "./worktree-disk";

let root: string;
let outside: string;

beforeAll(async () => {
  root = await mkdtemp(join(appTmpRoot("projects",), "disk-",),);
  outside = await mkdtemp(join(appTmpRoot("projects",), "disk-out-",),);
  await writeFile(join(root, "a.txt",), "12345",);
  await mkdir(join(root, ".git",), { recursive: true, },);
  await writeFile(join(root, ".git", "big",), "x".repeat(10_000,),);
  await mkdir(join(root, "nested", "deep",), { recursive: true, },);
  await writeFile(join(root, "nested", "deep", "b.txt",), "1234567",);
  await writeFile(join(outside, "big.bin",), "y".repeat(50_000,),);
  await symlink(join(outside, "big.bin",), join(root, "link-out",),);
  await symlink(join(root, "nested",), join(root, "link-dir",),);
},);

afterAll(async () => {
  await rm(root, { recursive: true, force: true, },);
  await rm(outside, { recursive: true, force: true, },);
},);

describe("sumWorktreeDiskBytes", () => {
  it("sums regular files exactly, skipping .git and symlink targets", async () => {
    const { lstat, } = await import("node:fs/promises");
    const linkSize = (await lstat(join(root, "link-out",),)).size;
    const dirLinkSize = (await lstat(join(root, "link-dir",),)).size;
    expect(sumWorktreeDiskBytes(root,),).toBe(5 + 7 + linkSize + dirLinkSize,);
    expect(WORKTREE_DISK_MAX_ENTRIES,).toBe(100_000,);
  });

  it("returns null past an injected entry cap and for a missing root", () => {
    expect(sumWorktreeDiskBytes(root, { maxEntries: 2, },),).toBeNull();
    expect(sumWorktreeDiskBytes(root, { maxDepth: 0, },),).toBeNull();
    expect(sumWorktreeDiskBytes(join(root, "nope",),),).toBeNull();
  });
});
