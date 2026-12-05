// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// spawn-logged.test.ts — the drain contract: a child that writes far more
// than the ~64KB pipe buffer to BOTH streams must be able to exit (with the
// old unread-pipe spawns it blocked forever), lines reach the logger child at
// debug level, and over-long lines are capped.

import { expect, test, } from "bun:test";
import type { Logger, } from "../../logger";
import { spawnLogged, } from "./spawn-logged";
import type { ServerExternalHost, } from "./types";

interface Recorder {
  debugLines: string[];
  warnings: string[];
}

function makeHost(): { host: ServerExternalHost; rec: Recorder } {
  const rec: Recorder = { debugLines: [], warnings: [], };
  const child: Logger = {
    debug: (msg: string,) => {
      rec.debugLines.push(msg,);
    },
    warn: (msg: string,) => {
      rec.warnings.push(msg,);
    },
  } as unknown as Logger;

  const host = {
    log: { child: () => child, },
  } as unknown as ServerExternalHost;

  return { host, rec, };
}

// One ~205KB line to each stream: an undrained 64KB pipe would wedge the
// child mid-write and this await would never resolve — the regression signal.
const FLOOD = `const big = "x".repeat(210 * 1024) + "\\n";
process.stdout.write("hello-from-stdout\\n");
process.stdout.write(big);
process.stderr.write("hello-from-stderr\\n");
process.stderr.write(big);
`;

test("a child flooding both streams past the pipe buffer can still exit", async () => {
  const { host, rec, } = makeHost();
  const proc = spawnLogged({
    cmd: [process.execPath, "-e", FLOOD,],
    name: "flood-child",
    host,
  },);

  await proc.exited;
  expect(rec.debugLines.some((l,) => l === "hello-from-stdout"),).toBe(true,);
  expect(rec.debugLines.some((l,) => l === "hello-from-stderr"),).toBe(true,);
});

test("an over-long line is capped with a truncation marker", async () => {
  const { host, rec, } = makeHost();
  const proc = spawnLogged({
    cmd: [process.execPath, "-e", FLOOD,],
    name: "flood-child",
    host,
  },);

  await proc.exited;
  const capped = rec.debugLines.filter((l,) => l.endsWith("…[truncated]",));
  expect(capped.length,).toBeGreaterThan(0,);
  expect(capped[0]!.length,).toBe(4096 + "…[truncated]".length,);
  // And the cap is the ceiling: nothing longer was ever emitted.
  expect(rec.debugLines.every((l,) => l.length <= 4096 + "…[truncated]".length),).toBe(true,);
});

test("both streams are drained without unhandled stream errors", async () => {
  const { host, rec, } = makeHost();
  const proc = spawnLogged({
    cmd: [process.execPath, "-e", 'process.stdout.write("a\\nb\\n"); process.stderr.write("c\\n");',],
    name: "lines-child",
    host,
  },);

  await proc.exited;
  expect(rec.debugLines,).toContain("a",);
  expect(rec.debugLines,).toContain("b",);
  expect(rec.debugLines,).toContain("c",);
  expect(rec.warnings,).toHaveLength(0,);
});
