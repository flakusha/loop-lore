// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { perFileStats, } from "./coverage/lcov.mjs";

describe("perFileStats", () => {
  test("unions duplicate SF records instead of last-record-wins", () => {
    // bun test --parallel --isolate appends one record per worker process;
    // the last record alone must not decide the file's coverage.
    const stats = perFileStats([
      "SF:src/elysia-app.ts\nLF:3\nLH:1\nDA:1,1\nDA:2,0\nDA:3,0\n",
      "SF:src/elysia-app.ts\nLF:3\nLH:1\nDA:1,0\nDA:2,1\nDA:3,0\n",
    ],);
    expect(stats["src/elysia-app.ts"],).toEqual({ lf: 3, lh: 2, },);
  });

  test("keeps LF/LH for records without DA lines", () => {
    // Legacy fixtures and zero-line (type-only) records carry only LF/LH.
    const stats = perFileStats(["SF:src/chat/thing.ts\nLF:2\nLH:1\n",],);
    expect(stats["src/chat/thing.ts"],).toEqual({ lf: 2, lh: 1, },);
  });
});
