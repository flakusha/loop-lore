// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The settings PATCH allowlist, documentation schema and registry must name
 * the same keys with the same constraints; unknown keys still fail closed.
 */
import { describe, expect, test, } from "bun:test";
import { USER_SETTINGS, } from "../../../packages/core/src/config/sections/user-settings";
import {
  invalidSettingsValueKeys,
  rejectedSettingsKeys,
  SettingsUpdateAllowedKeys,
  SettingsUpdateBody,
} from "./settings";

type Property = Record<string, unknown>;

const properties = (SettingsUpdateBody as unknown as {
  properties: Record<string, Property>,
}).properties;

/** @param key - allowlisted settings key */
function schemaFor(key: string,): Property {
  const property = properties[key];
  expect(property,).toBeDefined();
  return property!;
}

describe("user settings registry contract", () => {
  test("allowlist, schema properties and registry name the same keys", () => {
    const keys = USER_SETTINGS.map((descriptor,) => descriptor.key,);
    expect(SettingsUpdateAllowedKeys,).toEqual(keys,);
    expect(Object.keys(properties,).sort(),).toEqual([...keys,].sort(),);
  });

  test("schema constraints follow the registry", () => {
    for (const descriptor of USER_SETTINGS) {
      const property = schemaFor(descriptor.key,);
      if (descriptor.maxLength !== undefined) {
        const stringSchema = descriptor.nullable
          ? (property.anyOf as Property[])[0]!
          : property;

        expect(stringSchema.maxLength,).toBe(descriptor.maxLength,);
      }

      if (descriptor.minimum !== undefined) { expect(property.minimum,).toBe(descriptor.minimum,); }
      if (descriptor.maximum !== undefined) { expect(property.maximum,).toBe(descriptor.maximum,); }
      if (descriptor.type === "enum") { expect(property.enum,).toEqual(descriptor.options,); }
      if (descriptor.type === "boolean" || descriptor.type === "object") {
        expect(property.type,).toBe(descriptor.type,);
      }
    }
  });

  test("shipped UI-written keys have the expected shapes", () => {
    expect(schemaFor("contentLocale",).maxLength,).toBe(32,);
    expect(schemaFor("workflowSelections",).type,).toBe("object",);
    for (const key of ["enterToSend", "autoScroll", "inlinePreview",] as const) {
      expect(schemaFor(key,).type,).toBe("boolean",);
    }
  });

  test("unknown keys are still rejected", () => {
    expect(rejectedSettingsKeys({ theme: "dark", admin: true, },),).toEqual(["admin",],);
  });

  test("value validator accepts registry-valid values", () => {
    expect(invalidSettingsValueKeys({
      theme: "dark",
      fontSize: 16,
      detailLevel: "Basic",
      customInstructions: null,
      backupTypes: { chat: true, },
      workflowSelections: { sdxl: "base", },
    },),).toEqual([],);
  });

  test("value validator reports type, range, enum and record violations", () => {
    expect(invalidSettingsValueKeys({ fontSize: "16", },),).toEqual(["fontSize",],);
    expect(invalidSettingsValueKeys({ temperature: 3, },),).toEqual(["temperature",],);
    expect(invalidSettingsValueKeys({ maxTokens: 1.5, },),).toEqual(["maxTokens",],);
    expect(invalidSettingsValueKeys({ detailLevel: "Nope", },),).toEqual(["detailLevel",],);
    expect(invalidSettingsValueKeys({ enterToSend: "yes", },),).toEqual(["enterToSend",],);
    expect(invalidSettingsValueKeys({ backupTypes: { chat: "yes", }, },),).toEqual(["backupTypes",],);
  });

  test("value validator leaves keys outside the registry to the allowlist", () => {
    expect(invalidSettingsValueKeys({ isAdmin: true, },),).toEqual([],);
  });
});