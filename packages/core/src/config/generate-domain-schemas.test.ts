// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { buildDomainSchemas, } from "./generate-domain-schemas";

describe("buildDomainSchemas", () => {
  test("emits deterministic JSON for every mapped domain", () => {
    const first = buildDomainSchemas();
    const second = buildDomainSchemas();

    expect(first.size,).toBeGreaterThan(0,);
    expect([...first.keys(),],).toEqual([...second.keys(),],);
    for (const [name, text,] of first) {
      expect(text,).toBe(second.get(name,),);
      expect(JSON.parse(text,).title,).toContain("Loop Lore",);
      expect(name,).toMatch(/^config\..+\.schema\.json$/,);
    }
  });
});
