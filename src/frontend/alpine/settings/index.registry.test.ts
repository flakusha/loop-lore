// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** The settings page takes its initial values from the user-settings registry. */
import { describe, expect, test, } from "bun:test";
import { uiSettingDefaults, USER_SETTINGS, } from "../../../../packages/core/src/config/sections/user-settings";

(globalThis as { settingsPage?: unknown }).settingsPage = undefined;
await import("./index");

function page(): Record<string, unknown> {
  const factory = (globalThis as { settingsPage?: () => Record<string, unknown> }).settingsPage;
  expect(factory,).toBeDefined();
  return factory!();
}

describe("settings page defaults", () => {
  test("settings-page state defaults match the registry", () => {
    const state = page();
    const defaults = uiSettingDefaults();
    const uiKeys = USER_SETTINGS.filter((d,) => d.surface === "ui");
    expect(Object.keys(defaults,).sort(),).toEqual(uiKeys.map((d,) => d.key).sort(),);
    for (const descriptor of uiKeys) {
      expect(state[descriptor.key],).toEqual(descriptor.default,);
    }
  });

  test("API-only keys have no settings-page state", () => {
    const state = page();
    for (const descriptor of USER_SETTINGS.filter((d,) => d.surface === "api-only")) {
      expect(descriptor.key in state,).toBe(false,);
    }
  });
});
