// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import {
  SourceUpdateApplyBody,
  SourceUpdateApplyResponse,
  SourceUpdateDiffEntry,
  SourceUpdateResponse,
} from "./character-updates";

interface ObjectSchemaShape {
  type?: string;
  required?: string[];
  properties?: Record<string, unknown>;
}

function shape(schema: unknown): ObjectSchemaShape {
  return schema as ObjectSchemaShape;
}

describe("character-updates schemas", () => {
  test("all exports are object schemas", () => {
    for (const schema of [
      SourceUpdateApplyBody,
      SourceUpdateDiffEntry,
      SourceUpdateResponse,
      SourceUpdateApplyResponse,
    ]) {
      expect(shape(schema).type).toBe("object");
    }
  });

  test("apply body requires fields; diff entry requires the three values", () => {
    expect(shape(SourceUpdateApplyBody).required).toContain("fields");
    expect(shape(SourceUpdateDiffEntry).required).toEqual(
      expect.arrayContaining(["field", "localValue", "remoteValue",]),
    );
  });

  test("responses carry their documented fields", () => {
    expect(Object.keys(shape(SourceUpdateResponse).properties ?? {})).toEqual(
      expect.arrayContaining(["status", "localVersion", "remoteVersion", "sourceHost", "diff",]),
    );

    expect(Object.keys(shape(SourceUpdateApplyResponse).properties ?? {})).toEqual(
      expect.arrayContaining(["applied", "characterVersion",]),
    );
  });
});