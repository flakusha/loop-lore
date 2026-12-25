// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { existsSync, mkdtempSync, rmSync, symlinkSync, } from "node:fs";
import { tmpdir, } from "node:os";
import path from "node:path";
import { appTmpBase, appTmpRoot, } from "./tmp-root";

describe("appTmpRoot", () => {
  test("creates an isolated subsystem directory under the configured base", () => {
    const subsystem = `tmp-root-${process.pid}`;
    const base = process.env.LOOP_LORE_TMP_ROOT?.trim() || tmpdir();
    const root = appTmpRoot(subsystem,);
    try {
      expect(root,).toBe(path.join(base, "loop-lore", subsystem,),);
      expect(root.endsWith(subsystem,),).toBe(true,);
    } finally {
      rmSync(root, { recursive: true, force: true, },);
    }
  });

  test("bare tmpdir() fixtures resolve inside the app test bucket", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "tmp-root-preload-",),);
    try {
      expect(path.dirname(dir,),).toBe(appTmpRoot("test",),);
    } finally {
      rmSync(dir, { recursive: true, force: true, },);
    }
  });

  test("every subsystem shares one loop-lore parent and appTmpBase is pure", () => {
    const subsystem = `tmp-root-pure-${crypto.randomUUID()}`;
    const sibling = `tmp-root-sibling-${crypto.randomUUID()}`;
    const root = appTmpBase(subsystem,);
    expect(path.basename(path.dirname(root,),),).toBe("loop-lore",);
    expect(path.dirname(appTmpBase(sibling,),),).toBe(path.dirname(root,),);
    expect(existsSync(root,),).toBe(false,);
  });

  test("honors an override and rejects a symlink escape", () => {
    const previous = process.env.LOOP_LORE_TMP_ROOT;
    const base = mkdtempSync(path.join(tmpdir(), "tmp-root-base-",),);
    try {
      process.env.LOOP_LORE_TMP_ROOT = base;
      const root = appTmpRoot("override",);
      expect(root.startsWith(base + path.sep,),).toBe(true,);
      const outside = mkdtempSync(path.join(tmpdir(), "tmp-root-outside-",),);
      try {
        symlinkSync(outside, path.join(root, "..", "escape",), "dir",);
        expect(() => appTmpRoot("escape",)).toThrow(/escaped base/,);
      } finally {
        rmSync(outside, { recursive: true, force: true, },);
      }
    } finally {
      if (previous === undefined) {
        delete process.env.LOOP_LORE_TMP_ROOT;
      } else {
        process.env.LOOP_LORE_TMP_ROOT = previous;
      }

      rmSync(base, { recursive: true, force: true, },);
    }
  });
});
