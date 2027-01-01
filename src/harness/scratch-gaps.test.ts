// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct coverage for scratch name-policy and safe-delete exports:
 * run-id validation and the symlink-safe, root-confined recursive delete.
 */
import { afterEach, describe, expect, test, } from "bun:test";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { safeDelete, } from "./scratch-inspect";
import { isValidRunId, } from "./scratch-types";

describe("isValidRunId", () => {
  test("accepts alphanumerics with dots, dashes and underscores", () => {
    expect(isValidRunId("run-2027_01.a",),).toBe(true,);
    expect(isValidRunId("9",),).toBe(true,);
    expect(isValidRunId("A".repeat(128,),),).toBe(true,);
  });

  test("rejects traversal, separators, hidden names, NUL and over-long ids", () => {
    expect(isValidRunId("..",),).toBe(false,);
    expect(isValidRunId("a..b",),).toBe(false,);
    expect(isValidRunId("a/b",),).toBe(false,);
    expect(isValidRunId("a\\b",),).toBe(false,);
    expect(isValidRunId(".hidden",),).toBe(false,);
    expect(isValidRunId("bad\nid",),).toBe(false,);
    expect(isValidRunId(`bad${"\0"}id`,),).toBe(false,);
    expect(isValidRunId("",),).toBe(false,);
    expect(isValidRunId("A".repeat(129,),),).toBe(false,);
    expect(isValidRunId("-leading-dash",),).toBe(false,);
  });
});

describe("safeDelete", () => {
  let root = "";
  afterEach(() => {
    if (root !== "") { rmSync(root, { recursive: true, force: true, },); }
    root = "";
  },);

  test("deletes a file inside the scratch root and reports success", () => {
    root = mkdtempSync(join(tmpdir(), "sdel-",),);
    const file = join(root, "run.log",);
    writeFileSync(file, "x",);
    const errors: string[] = [];
    expect(safeDelete(file, root, errors,),).toBe(true,);
    expect(errors,).toEqual([],);
  });

  test("missing target is already gone: success without touching anything", () => {
    root = mkdtempSync(join(tmpdir(), "sdel-",),);
    const errors: string[] = [];
    expect(safeDelete(join(root, "absent.txt",), root, errors,),).toBe(true,);
    expect(errors,).toEqual([],);
  });

  test("refuses to delete a symlink instead of following it", () => {
    root = mkdtempSync(join(tmpdir(), "sdel-",),);
    const real = join(root, "keep.txt",);
    writeFileSync(real, "keep",);
    const link = join(root, "link.log",);
    symlinkSync(real, link,);
    const errors: string[] = [];
    expect(safeDelete(link, root, errors,),).toBe(false,);
    expect(errors.join("; ",),).toContain("refusing to delete symlink",);
    expect(lstatSync(link,).isSymbolicLink(),).toBe(true,);
    expect(readFileSync(real, "utf8",),).toBe("keep",);
  });

  test("refuses targets outside the confined root", () => {
    root = mkdtempSync(join(tmpdir(), "sdel-",),);
    const outside = mkdtempSync(join(tmpdir(), "sdel-out-",),);
    try {
      const victim = join(outside, "victim.txt",);
      writeFileSync(victim, "do not delete",);
      const errors: string[] = [];
      expect(safeDelete(victim, root, errors,),).toBe(false,);
      expect(errors.join("; ",),).toContain("refusing deletion outside scratch root",);
    } finally {
      rmSync(outside, { recursive: true, force: true, },);
    }
  });

  test("refuses targets whose parent resolves outside the root through a symlink", () => {
    root = mkdtempSync(join(tmpdir(), "sdel-",),);
    const outside = mkdtempSync(join(tmpdir(), "sdel-out-",),);
    try {
      const victim = join(outside, "victim.txt",);
      writeFileSync(victim, "do not delete",);
      symlinkSync(outside, join(root, "sub",),);
      const errors: string[] = [];
      expect(safeDelete(join(root, "sub", "victim.txt",), root, errors,),).toBe(false,);
      expect(errors.join("; ",),).toContain("refusing deletion outside scratch root",);
    } finally {
      rmSync(outside, { recursive: true, force: true, },);
    }
  });

  test("recursively deletes a nested directory tree bottom-up", () => {
    root = mkdtempSync(join(tmpdir(), "sdel-",),);
    const nested = join(root, "run-1", "inner",);
    mkdirSync(nested, { recursive: true, },);
    writeFileSync(join(nested, "a.json",), "{}",);
    writeFileSync(join(root, "run-1", "b.log",), "log",);
    const errors: string[] = [];
    expect(safeDelete(join(root, "run-1",), root, errors,),).toBe(true,);
    expect(errors,).toEqual([],);
  });
});
