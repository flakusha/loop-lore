// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { expect, test, } from "bun:test";
import { clampCell, describeAnalysis, describeToken, } from "./a11y";

test("clampCell pins coordinates to the rendered range", () => {
  expect(clampCell(-1, 10,),).toBe(0,);
  expect(clampCell(0, 10,),).toBe(0,);
  expect(clampCell(5, 10,),).toBe(5,);
  expect(clampCell(9, 10,),).toBe(9,);
  expect(clampCell(99, 10,),).toBe(9,);
});

test("describeToken names the token and its cell", () => {
  expect(describeToken({ id: "e1", name: "Aria", kind: "pc", x: 2, y: 3, }, "Selected",),).toBe(
    "Selected Aria, pc, at (2, 3)",
  );
});

test("describeAnalysis summarizes moves or stays empty", () => {
  expect(describeAnalysis(null,),).toBe("",);
  expect(
    describeAnalysis({
      movements: [{ entityId: "e1", from: { x: 1, y: 1, }, to: { x: 2, y: 2, }, },],
      added: ["e2",],
      removed: ["e3",],
    },),
  ).toBe("Moved: 1 · Added: 1 · Removed: 1",);
});
