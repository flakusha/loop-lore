// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Templates tab markup — FE-013 regression.
 *
 * `editingTemplate` starts null and is only set while a template cell is
 * being edited, yet the templates grid renders for every selected profile.
 * Every Alpine expression that dereferences `editingTemplate` must guard
 * the null case first, or Alpine throws
 * `Cannot read properties of null (reading 'detail')` on selection.
 */
import { describe, expect, test, } from "bun:test";
import { readFileSync, } from "node:fs";
import { join, } from "node:path";

const html = readFileSync(
  join(import.meta.dir, "..", "..", "components", "admin", "templates-panel.html",),
  "utf8",
);

describe("admin templates panel — editingTemplate null guard (FE-013)", () => {
  test("every editingTemplate dereference in an x-if is null-guarded", () => {
    const exprs = [...html.matchAll(/x-if="([^"]*editingTemplate[^"]*)"/g,),].map((m,) => m[1] ?? "");
    expect(exprs.length,).toBeGreaterThan(0,);
    for (const expr of exprs) {
      const guarded = expr.startsWith("editingTemplate &&",) || expr.startsWith("!editingTemplate ||",);
      expect(guarded,).toBe(true,);
    }
  });
});
