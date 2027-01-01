// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { isUsableContextBudget, resolveContextBudget, } from "./context-window-config";

describe("isUsableContextBudget", () => {
  test("accepts positive budgets and rejects unset or non-positive ones", () => {
    expect(isUsableContextBudget(32_000,),).toBe(true,);
    expect(isUsableContextBudget(1,),).toBe(true,);
    expect(isUsableContextBudget(0,),).toBe(false,);
    expect(isUsableContextBudget(-5,),).toBe(false,);
    expect(isUsableContextBudget(null,),).toBe(false,);
    expect(isUsableContextBudget(undefined,),).toBe(false,);
    expect(isUsableContextBudget(Number.NaN,),).toBe(false,);
  });
});

describe("resolveContextBudget", () => {
  test("explicit override wins over chat and registry budgets", () => {
    expect(resolveContextBudget({ explicit: 1000, chatMaxTokens: 2000, registryMaxTokens: 3000, },),).toBe(1000,);
  });

  test("a zero explicit override falls through instead of zeroing the budget", () => {
    expect(resolveContextBudget({ explicit: 0, chatMaxTokens: 2000, registryMaxTokens: 3000, },),).toBe(2000,);
    expect(resolveContextBudget({ explicit: null, chatMaxTokens: undefined, registryMaxTokens: 3000, },),).toBe(3000,);
  });

  test("falls back to the default when no source is usable", () => {
    expect(resolveContextBudget({},),).toBe(32_000,);
    expect(resolveContextBudget({ explicit: 0, chatMaxTokens: 0, },),).toBe(32_000,);
  });
});
