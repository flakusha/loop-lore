// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { aggregateModules, perFileStats, } from "./coverage/lcov.mjs";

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

describe("aggregateModules package bucketing", () => {
  test("buckets each package per-package; src buckets stay flat and distinct", () => {
    const modules = aggregateModules([
      "SF:src/chat/service.ts\nLF:2\nLH:1\n",
      "SF:src/config/app.ts\nLF:1\nLH:1\n",
      "SF:src/index.ts\nLF:1\nLH:1\n",
      "SF:packages/core/src/config/schema.ts\nLF:4\nLH:2\n",
      "SF:packages/core/src/index.ts\nLF:1\nLH:0\n",
      "SF:packages/assets/src/assets/serve.ts\nLF:2\nLH:2\n",
      "SF:packages/assets/src/index.ts\nLF:1\nLH:1\n",
      "SF:packages/plugins/src/plugins/loader.ts\nLF:2\nLH:1\n",
      "SF:packages/plugins/src/index.ts\nLF:1\nLH:1\n",
      "SF:packages/i18n/src/translator.ts\nLF:2\nLH:2\n",
      "SF:packages/i18n/src/index.ts\nLF:3\nLH:3\n",
    ],);
    // src buckets unchanged, and never merged with same-named package dirs.
    expect(modules.chat,).toEqual({ lf: 2, lh: 1, },);
    expect(modules.config,).toEqual({ lf: 1, lh: 1, },);
    expect(modules["(root)"],).toEqual({ lf: 1, lh: 1, },);
    // Every package buckets under its own `<pkg>:` prefix.
    expect(modules["core:config"],).toEqual({ lf: 4, lh: 2, },);
    expect(modules["core:(root)"],).toEqual({ lf: 1, lh: 0, },);
    expect(modules["assets:assets"],).toEqual({ lf: 2, lh: 2, },);
    expect(modules["assets:(root)"],).toEqual({ lf: 1, lh: 1, },);
    expect(modules["plugins:plugins"],).toEqual({ lf: 2, lh: 1, },);
    expect(modules["plugins:(root)"],).toEqual({ lf: 1, lh: 1, },);
    // i18n src files are all top-level, so they share the package root bucket.
    expect(modules["i18n:(root)"],).toEqual({ lf: 5, lh: 5, },);
    expect(modules.packages,).toBeUndefined();
  });

  test("a ./packages/... SF spelling buckets like packages/...", () => {
    const modules = aggregateModules([
      "SF:./packages/core/src/native/loader.ts\nLF:2\nLH:2\n",
    ],);
    expect(modules["core:native"],).toEqual({ lf: 2, lh: 2, },);
  });
});
