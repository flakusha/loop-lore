// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import { splitCsv, } from "./boards-shared";

describe("splitCsv", () => {
  test("splits plain rows and drops the trailing empty row", () => {
    expect(splitCsv("a,b\nc,d\n",),).toEqual([["a", "b",], ["c", "d",],],);
  });

  test("handles CRLF line endings", () => {
    expect(splitCsv("a,b\r\nc,d\r\n",),).toEqual([["a", "b",], ["c", "d",],],);
  });

  test("keeps commas and newlines inside quoted cells", () => {
    expect(splitCsv('"a,b","line1\nline2"',),).toEqual([["a,b", "line1\nline2",],],);
  });

  test("unescapes doubled quotes inside quoted cells", () => {
    expect(splitCsv('"say ""hi""",ok',),).toEqual([['say "hi"', "ok",],],);
  });

  test("preserves empty cells, including a trailing one", () => {
    expect(splitCsv("a,,c",),).toEqual([["a", "", "c",],],);
    expect(splitCsv("a,\n",),).toEqual([["a", "",],],);
  });

  test("returns no rows for an empty body", () => {
    expect(splitCsv("",),).toEqual([],);
  });
});
