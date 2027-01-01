// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct tests for the `fs-openat2` exports: the beneath-confined fd
 * helpers plus the forced-fallback seam.
 *
 * Resource contract: temp dirs under the OS tmpdir (mkdtemp, unique per
 * test file run), no ports, no shared globals beyond the module's own
 * `forced` flag, which `afterEach` restores to probing.
 */
import { afterEach, describe, expect, test, } from "bun:test";
import { closeSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import {
  beneathTarget,
  readFdUpto,
  setBeneathAvailableForTests,
  withBeneathFd,
  writeFdTruncated,
} from "./fs-openat2.js";

afterEach(() => {
  setBeneathAvailableForTests(null,);
},);

describe("fs-openat2 fallback seam", () => {
  test("forced fallback refuses every hardened call", async () => {
    setBeneathAvailableForTests(false,);
    await expect(withBeneathFd("/nope", "f", "read", async () => "x",),).resolves.toBeNull();
    expect(readFdUpto(0, 16,),).toBeNull();
    expect(writeFdTruncated(0, new Uint8Array([1,],),),).toBe(false,);
  });
});

describe("fs-openat2 live path", () => {
  test("beneathTarget splits a pre-resolved target", async () => {
    const root = mkdtempSync(join(tmpdir(), "openat2-",),);
    try {
      const hit = await beneathTarget(root, join(root, "leaf.txt",),);
      expect(hit?.rel,).toBe("leaf.txt",);
      expect(await beneathTarget(join(root, "missing",), join(root, "missing", "leaf.txt",),),).toBeNull();
      expect(await beneathTarget(root, join(tmpdir(), "elsewhere.txt",),),).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true, },);
    }
  });

  test("readFdUpto reads content and caps overlong reads", async () => {
    if (process.platform !== "linux") { return; }
    const root = mkdtempSync(join(tmpdir(), "openat2-",),);
    try {
      const file = join(root, "r.txt",);
      writeFileSync(file, "hello",);
      const hit = await withBeneathFd(realpathSync(root,), "r.txt", "read", async (fd,) => readFdUpto(fd, 1024,),);
      expect(hit?.toString(),).toBe("hello",);
      const fd = openSync(file, "r",);
      try {
        expect(readFdUpto(fd, 2,),).toBeNull();
      } finally {
        closeSync(fd,);
      }
    } finally {
      rmSync(root, { recursive: true, force: true, },);
    }
  });

  test("writeFdTruncated replaces file content", async () => {
    if (process.platform !== "linux") { return; }
    const root = mkdtempSync(join(tmpdir(), "openat2-",),);
    try {
      const file = join(root, "w.txt",);
      writeFileSync(file, "stale contents here",);
      const ok = await withBeneathFd(
        realpathSync(root,),
        "w.txt",
        "write",
        async (fd,) => writeFdTruncated(fd, new TextEncoder().encode("new",),),
      );

      expect(ok,).toBe(true,);
      expect(readFileSync(file, "utf8",),).toBe("new",);
    } finally {
      rmSync(root, { recursive: true, force: true, },);
    }
  });
});
