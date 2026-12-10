// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import {
  scanPlanStatuses,
  statusVocabVerdict,
  strictStatusOffences,
} from "./check-status-vocab.js";
import { ADVISORY_GATES, checks, } from "./check/parallel/gate-table.mjs";

function planDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "status-vocab-",),);
  mkdirSync(join(dir, "tickets",),);
  mkdirSync(join(dir, "epics",),);
  return dir;
}

describe("strictStatusOffences", () => {
  test("bare canonical tokens pass", () => {
    expect(
      strictStatusOffences("tickets/a.md", [
        { line: 5, value: "Not Started", },
        { line: 9, value: "Wontfix", },
      ],),
    ).toEqual([],);
  });

  test("case, decoration and annotations are rejected", () => {
    const offences = strictStatusOffences("tickets/a.md", [
      { line: 5, value: "done", },
      { line: 6, value: "⬜ Not Started", },
      { line: 7, value: "Done (landed on dev)", },
      { line: 8, value: "not-yet-implemented", },
    ],);
    expect(offences.map((o,) => [o.line, o.value,]),).toEqual([
      [6, "done",],
      [7, "⬜ Not Started",],
      [8, "Done (landed on dev)",],
      [9, "not-yet-implemented",],
    ],);
  });
});

describe("scanPlanStatuses", () => {
  test("flags header values in tickets and epics, skips fences and bodies", () => {
    const dir = planDir();
    try {
      writeFileSync(
        join(dir, "tickets", "TASK-a.md",),
        ["**Status:** Done (merged)", "```", "**Status:** open", "```",].join("\n",),
      );
      writeFileSync(join(dir, "epics", "epic-a.md",), "**Status:** done",);
      writeFileSync(
        join(dir, "tickets", "TASK-b.md",),
        ["**Status:** Not Started", ...Array<string>(35,).fill("filler",), "**Status:** free text",].join(
          "\n",
        ),
      );
      expect(scanPlanStatuses(dir,).map((o,) => o.file),).toEqual([
        "tickets/TASK-a.md",
        "epics/epic-a.md",
      ],);
    } finally {
      rmSync(dir, { recursive: true, force: true, },);
    }
  });
});

describe("statusVocabVerdict", () => {
  test("clean scan exits 0", () => {
    const verdict = statusVocabVerdict([],);
    expect(verdict.exitCode,).toBe(0,);
    expect(verdict.lines,).toEqual([
      "status-vocab OK (Not Started | In Progress | Blocked | Done | Wontfix | Postponed)",
    ],);
  });

  test("an offence names the file, line and value, and exits 1", () => {
    const verdict = statusVocabVerdict([{ file: "tickets/a.md", line: 6, value: "done", },],);
    expect(verdict.exitCode,).toBe(1,);
    expect(verdict.lines[0],).toBe(
      'tickets/a.md:6: status "done" is not one of: Not Started | In Progress | Blocked | Done | Wontfix | Postponed',
    );
    expect(verdict.lines.at(-1,),).toBe("status-vocab FAIL: 1 non-canonical status value(s)",);
  });
});

describe("gate registration", () => {
  test("status-vocab gate exists and is blocking", () => {
    expect(checks["plan - status vocab"],).toBe("bun run scripts/check-status-vocab.ts",);
    expect(ADVISORY_GATES.has("plan - status vocab",),).toBe(false,);
  });
});
