// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** The user config-menu catalog and its field maps must mirror the registry. */
import { describe, expect, test, } from "bun:test";
import { buildUserConfigMenu, } from "../../packages/core/src/config/sections/menu";
import {
  USER_FIELD_OPTIONS,
  USER_FIELD_TYPES,
} from "../../packages/core/src/config/sections/menu-data";
import { USER_SETTINGS, } from "../../packages/core/src/config/sections/user-settings";

describe("user config-menu registry contract", () => {
  test("user fields mirror the registry", () => {
    const fields = buildUserConfigMenu()[0]!.fields;
    expect(fields.map((field,) => field.key),).toEqual(USER_SETTINGS.map((d,) => d.key),);
    for (const field of fields) {
      const descriptor = USER_SETTINGS.find((d,) => d.key === field.key)!;
      expect(field.type,).toBe(descriptor.type,);
      expect(field.secret,).toBe(descriptor.secret === true,);
      expect(field.options,).toEqual(descriptor.options ? [...descriptor.options,] : undefined,);
      expect(field.scope,).toBe("user",);
      expect(field.editable,).toBe(true,);
    }
  });

  test("derived field maps do not drift", () => {
    expect(USER_FIELD_TYPES,).toEqual(
      Object.fromEntries(USER_SETTINGS.map((d,) => [d.key, d.type,]),),
    );

    expect(USER_FIELD_OPTIONS,).toEqual(
      Object.fromEntries(
        USER_SETTINGS.filter((d,) => d.options !== undefined)
          .map((d,) => [d.key, [...d.options ?? [],],]),
      ),
    );
  });

  test("API-only settings stay classified", () => {
    const apiOnly = USER_SETTINGS.filter((d,) => d.surface === "api-only").map((d,) => d.key);
    expect(apiOnly,).toContain("customInstructions",);
    expect(apiOnly,).toContain("comfyUiModels",);
  });
});
