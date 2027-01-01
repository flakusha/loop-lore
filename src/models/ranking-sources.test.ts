// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { authorityOf, isKnownSource, isSourceDisabled, } from "./ranking-sources";

describe("ranking sources", () => {
  test("registered sources expose their authority", () => {
    expect(authorityOf("loop-lore",),).toBe("local-measured",);
    expect(authorityOf("lmarena",),).toBe("community",);
    expect(isKnownSource("llmfit",),).toBe(true,);
  });

  test("unknown sources fail neutral, never into a quality claim", () => {
    expect(authorityOf("mystery-board",),).toBe("benchmark",);
    expect(isKnownSource("mystery-board",),).toBe(false,);
    // Prototype keys are not registry entries.
    expect(isKnownSource("toString",),).toBe(false,);
  });

  test("disabled sources match exactly", () => {
    const overrides = { disabledSources: ["lmarena",], };
    expect(isSourceDisabled("lmarena", overrides,),).toBe(true,);
    expect(isSourceDisabled("livebench", overrides,),).toBe(false,);
  });
});
