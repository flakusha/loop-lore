// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The layout template is cached per render path, so the cache must key on the
 * file mtime: an edited layout.html has to win over the cached markup while an
 * untouched file keeps paying only a statSync.
 */
import { afterEach, describe, expect, test, } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync, } from "node:fs";
import { join, } from "node:path";
import { readCachedTemplate, } from "./template-cache";

const scratchRoot = join(import.meta.dir, "..", "..", "..", ".tmp",);
const dirs: string[] = [];

function tempDir(): string {
  mkdirSync(scratchRoot, { recursive: true, },);
  const dir = mkdtempSync(join(scratchRoot, "layout-cache-",),);
  dirs.push(dir,);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0,)) { rmSync(dir, { recursive: true, force: true, },); }
},);

describe("readCachedTemplate", () => {
  test("re-reads a template after its mtime changes", () => {
    const file = join(tempDir(), "layout.html",);
    writeFileSync(file, "first",);
    expect(readCachedTemplate(file,),).toBe("first",);

    writeFileSync(file, "second",);
    // Force a distinct mtime: a same-tick rewrite can coalesce on some filesystems.
    const future = new Date(Date.now() + 10_000,);
    utimesSync(file, future, future,);
    expect(readCachedTemplate(file,),).toBe("second",);
  });

  test("returns null for a missing template", () => {
    expect(readCachedTemplate(join(tempDir(), "missing.html",),),).toBeNull();
  });
});
