// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile, } from "node:fs/promises";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { measureDirectoryBytes, } from "./sandbox";

describe("measureDirectoryBytes", () => {
  test("exact total without a budget; early-exits once over budget", async () => {
    const root = await mkdtemp(join(tmpdir(), "measure-bytes-",),);
    try {
      for (let i = 0; i < 20; i++) {
        await writeFile(join(root, `f${i}`,), "x".repeat(100,),);
      }

      const sub = join(root, "sub",);
      await mkdir(sub,);
      await writeFile(join(sub, "g",), "y".repeat(50,),);

      expect(await measureDirectoryBytes(root,),).toBe(2050,);

      const over = await measureDirectoryBytes(root, 250,);
      expect(over,).toBeGreaterThan(250,);
      expect(over,).toBeLessThan(2050,);

      expect(await measureDirectoryBytes(join(root, "missing",),),).toBe(0,);
    } finally {
      await rm(root, { recursive: true, force: true, },);
    }
  });
});
