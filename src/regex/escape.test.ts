// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { escapeRegExp, } from "./escape";

describe("escapeRegExp", () => {
  test("escapes metacharacters so the input matches literally", () => {
    const raw = "a.b*c+d?e^f$g(h)i[j]k{l}m|n\\o";
    const re = new RegExp(escapeRegExp(raw,),);
    expect(re.test(raw,),).toBe(true,);
    expect(re.test("aXbXcXdXeXfXgXhXiXjXkXlXmXnXo",),).toBe(false,);
  });

  test("leaves plain text untouched", () => {
    expect(escapeRegExp("hello",),).toBe("hello",);
    expect(escapeRegExp("",),).toBe("",);
  });
});
