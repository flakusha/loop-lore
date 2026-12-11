// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import {
  appendStatusNote,
  migrateStatusRows,
  splitAnnotation,
} from "./plan-ticket-status-migrate.js";

const TOKENS = ["Not Started", "In Progress", "Blocked", "Done", "Wontfix", "Postponed",];

describe("splitAnnotation", () => {
  test("splits a balanced trailing group, including nested parens", () => {
    expect(splitAnnotation("Done (landed on dev: fix x (see y))",),).toEqual([
      "Done",
      "landed on dev: fix x (see y)",
    ],);
  });
  test("returns null without a trailing group", () => {
    expect(splitAnnotation("Done",),).toBeNull();
    expect(splitAnnotation("not started (yet",),).toBeNull();
  });
});

describe("appendStatusNote", () => {
  test("creates the section at the end of the document", () => {
    expect(appendStatusNote("body\n", "landed",),).toBe(
      "body\n\n## Notes\n\n- Status note (migrated from the **Status:** line): landed\n",
    );
  });
  test("appends inside an existing section without clobbering its bullets", () => {
    const text = "## Notes\n\n- existing\n\n## Resolution\n\n- x";
    expect(appendStatusNote(text, "landed",),).toBe(
      "## Notes\n\n- existing\n- Status note (migrated from the **Status:** line): landed\n\n## Resolution\n\n- x",
    );
  });
});

describe("migrateStatusRows", () => {
  test("rewrites unambiguous spellings and moves annotations to Notes", () => {
    const text = ["# T", "", "**Status:** ✅ Done (landed on dev)", "**Priority:** low",].join("\n",);
    const result = migrateStatusRows(text, [
      { line: 2, text: "**Status:** ✅ Done (landed on dev)", value: "✅ Done (landed on dev)", },
    ],);
    expect(result.text,).toBe(
      "# T\n\n**Status:** Done\n**Priority:** low\n\n## Notes\n\n- Status note (migrated from the **Status:** line): landed on dev\n",
    );
    expect(result.needsOwner,).toEqual([],);
  });

  test("is idempotent", () => {
    const rows = [{ line: 0, text: "**Status:** done", value: "done", },];
    const once = migrateStatusRows("**Status:** done", rows,);
    expect(migrateStatusRows(once.text, [{ ...rows[0]!, text: once.text, value: "Done", },],),).toEqual(
      { text: once.text, migrations: [], needsOwner: [], },
    );
  });

  test("ambiguous spellings are reported and left untouched", () => {
    const text = "**Status:** partial";
    const result = migrateStatusRows(text, [{ line: 0, text, value: "partial", },],);
    expect(result,).toEqual({ text, migrations: [], needsOwner: ["partial",], },);
  });

  test("every canonical token is left alone", () => {
    for (const token of TOKENS) {
      const text = `**Status:** ${token}`;
      expect(migrateStatusRows(text, [{ line: 0, text, value: token, },],).text,).toBe(text,);
    }
  });
});
