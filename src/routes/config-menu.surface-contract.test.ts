// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pure data contract for the config surfaces: the admin/user catalogs, the
 * editable key maps and the settings PATCH allowlist must not drift apart.
 * No DB, HTTP, HTML parsing or production behavior is involved.
 */
import { expect, test, } from "bun:test";
import { buildConfigMenu, type ConfigMenuField, } from "../config/sections/menu";
import { EDITABLE_KEY_MAP, STANDALONE_KEYS, } from "../config/sections/menu-data";
import { SettingsUpdateAllowedKeys, } from "../validation/schemas/settings";

/** Allowlisted settings whose write path lives outside the config menu. */
const ELSEWHERE_SETTINGS_KEYS: Record<string, true> = {
  customInstructions: true, // API-only: no control on the settings page
  comfyUiModels: true, // managed by the ComfyUI local-model/admin flows
  workflowSelections: true, // settings > workflows writes via a dedicated endpoint
};

test("config catalogs and settings allowlist stay in sync", () => {
  const adminFields: ConfigMenuField[] = buildConfigMenu(true,).flatMap((section,) => section.fields);
  const userFields: ConfigMenuField[] = buildConfigMenu(false,).flatMap((section,) => section.fields);
  const adminByKey = new Map(adminFields.map((field,) => [field.key, field,] as const),);
  const userKeys = new Set(userFields.map((field,) => field.key),);
  const allowedKeys = new Set<string>(SettingsUpdateAllowedKeys,);

  for (const [section, mapped,] of Object.entries(EDITABLE_KEY_MAP,)) {
    for (const [fieldName, key,] of Object.entries(mapped,)) {
      const field = adminByKey.get(key,);
      expect(field, `editable ${section}.${fieldName} -> ${key} missing from admin catalog`,).toBeDefined();
      expect(field?.editable, `${key} must be editable in the admin catalog`,).toBe(true,);
    }
  }

  for (const standalone of STANDALONE_KEYS) {
    const field = adminByKey.get(standalone.key,);
    expect(field, `standalone ${standalone.key} missing from admin catalog`,).toBeDefined();
    expect(field?.editable, `${standalone.key} must be editable in the admin catalog`,).toBe(true,);
  }

  for (const field of userFields) {
    expect(allowedKeys.has(field.key,), `user catalog field ${field.key} missing from SettingsUpdateAllowedKeys`,)
      .toBe(true,);

    expect(field.editable, `user catalog field ${field.key} must be editable`,).toBe(true,);
  }

  for (const key of allowedKeys) {
    expect(
      userKeys.has(key,) || ELSEWHERE_SETTINGS_KEYS[key] === true,
      `allowlisted ${key} has no config-menu field or documented exemption`,
    ).toBe(true,);
  }
});
