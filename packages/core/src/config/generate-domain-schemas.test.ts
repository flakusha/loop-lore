// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, } from "node:fs";
import { join, } from "node:path";
import { createLogger, } from "../logger";
import { buildDomainSchemas, main, } from "./generate-domain-schemas";

describe("buildDomainSchemas", () => {
  test("emits deterministic JSON for every mapped domain", () => {
    const first = buildDomainSchemas();
    const second = buildDomainSchemas();

    expect(first.size,).toBeGreaterThan(0,);
    expect([...first.keys(),],).toEqual([...second.keys(),],);
    for (const [name, text,] of first) {
      expect(second.get(name,),).toBe(text,);
      expect(JSON.parse(text,).title,).toContain("Loop Lore",);
      expect(name,).toMatch(/^config\..+\.schema\.json$/,);
    }
  });

  test("main writes every generated schema into the target directory", () => {
    createLogger({ level: "error", },);
    mkdirSync(".tmp", { recursive: true, },);
    const dir = mkdtempSync(join(".tmp", "domain-schemas-main-",),);
    try {
      main(dir,);
      expect(readdirSync(dir,),).toHaveLength(buildDomainSchemas().size,);
    } finally {
      rmSync(dir, { recursive: true, force: true, },);
    }
  });
});
