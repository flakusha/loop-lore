// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { schemaOrgJsonLd, } from "./schema-org";

describe("schemaOrgJsonLd", () => {
  test("returns WebSite JSON-LD that parses back and is script-safe", () => {
    const json = schemaOrgJsonLd();
    expect(json,).toBe(schemaOrgJsonLd(),);
    expect(json,).not.toMatch(/[<>&]/u,);
    expect(JSON.parse(json,),).toEqual({
      "@context": "https://schema.org",
      "@type": "WebSite",
      description: "LLM RPG chat platform.",
      name: "Loop Lore",
    },);
  });
});
