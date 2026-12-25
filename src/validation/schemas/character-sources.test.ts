// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import {
  CharacterSourceProviderParams,
  CharacterSourceSearchQuery,
  CharacterSourceSummary,
  ImportLorebookBody,
  ImportRemoteBody,
  ImportUrlBody,
  SourceCharacter,
  SourceSearchResponse,
} from "./character-sources";

interface ObjectSchemaShape {
  type?: string;
  required?: string[];
  properties?: Record<string, unknown>;
}

function shape(schema: unknown): ObjectSchemaShape {
  return schema as ObjectSchemaShape;
}

describe("character-sources schemas", () => {
  test("all exports are object schemas", () => {
    const schemas = [
      CharacterSourceSearchQuery,
      CharacterSourceProviderParams,
      ImportRemoteBody,
      ImportLorebookBody,
      ImportUrlBody,
      CharacterSourceSummary,
      SourceCharacter,
      SourceSearchResponse,
    ];

    for (const schema of schemas) {
      expect(shape(schema).type).toBe("object");
    }
  });

  test("provider params require provider", () => {
    expect(shape(CharacterSourceProviderParams).required).toContain("provider");
  });

  test("import bodies require provider + remoteId; url body requires url", () => {
    expect(shape(ImportRemoteBody).required).toEqual(expect.arrayContaining(["provider", "remoteId",]));
    expect(shape(ImportLorebookBody).required).toEqual(expect.arrayContaining(["provider", "remoteId",]));
    expect(shape(ImportUrlBody).required).toContain("url");
  });

  test("search query properties are all optional", () => {
    const props = Object.keys(shape(CharacterSourceSearchQuery).properties ?? {});
    expect(props).toEqual(expect.arrayContaining(["q", "page", "pageSize", "nsfw", "tags", "sort",]));
    expect(shape(CharacterSourceSearchQuery).required ?? []).toEqual([]);
  });

  test("summary and character shapes carry their identity fields", () => {
    expect(Object.keys(shape(CharacterSourceSummary).properties ?? {})).toEqual(
      expect.arrayContaining(["id", "label", "health",]),
    );

    expect(Object.keys(shape(SourceCharacter).properties ?? {})).toEqual(
      expect.arrayContaining(["provider", "remoteId", "name", "tags", "nsfw",]),
    );

    expect(Object.keys(shape(SourceSearchResponse).properties ?? {})).toEqual(
      expect.arrayContaining(["items", "total", "page", "pageSize",]),
    );
  });
});