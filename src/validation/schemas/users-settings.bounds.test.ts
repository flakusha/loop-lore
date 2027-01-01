// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Bounds regression tests for users/settings validation schemas. */
import { describe, expect, test, } from "bun:test";
import { Value, } from "@sinclair/typebox/value";
import { SettingsUpdateBody, } from "./settings";
import { UserProfileUpdateBody, } from "./users";

describe("UserProfileUpdateBody", () => {
  test("accepts a birthDate within bound", () => {
    expect(Value.Check(UserProfileUpdateBody, { birthDate: "1990-01-01", },),).toBe(true,);
  });

  test("rejects an oversized birthDate", () => {
    expect(Value.Check(UserProfileUpdateBody, { birthDate: "x".repeat(33,), },),).toBe(false,);
  });

  test("leaves settings permissive (t.Any)", () => {
    expect(Value.Check(UserProfileUpdateBody, { settings: { anything: [1, 2,], }, },),).toBe(true,);
    expect(Value.Check(UserProfileUpdateBody, { settings: "raw", },),).toBe(true,);
  });
});

describe("SettingsUpdateBody record bounds", () => {
  test("accepts bounded record values", () => {
    expect(
      Value.Check(SettingsUpdateBody, {
        notifications: { email: true, },
        backupTypes: { chat: true, },
        workflowSelections: { portrait: "wf-1", },
      },),
    ).toBe(true,);
  });

  test("rejects a record with too many properties", () => {
    const many: Record<string, string> = {};
    for (let i = 0; i < 257; i++) { many[`k${i}`] = "v"; }
    expect(Value.Check(SettingsUpdateBody, { workflowSelections: many, },),).toBe(false,);
  });

  test("rejects an oversized string record value", () => {
    expect(
      Value.Check(SettingsUpdateBody, { workflowSelections: { portrait: "x".repeat(1025,), }, },),
    ).toBe(false,);
  });
});