// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the system_config key classifiers — restart-required,
 * per-chat overridable, and the decoration helper the admin UI renders.
 */
import { EDITABLE_SYSTEM_CONFIG_KEYS, } from "@loop-lore/core/config/sections/menu-data";
import { describe, expect, test, } from "bun:test";
import { SUPPORTED_AGE_GATE_MODES, } from "../age-gate/service";
import { decorateConfigEntry, isSecretConfigKeyName, validateEditableConfigValue, } from "./config-keys";

describe("decorateConfigEntry", () => {
  test("flags restart-required and per-chat overridable keys", () => {
    const entry = decorateConfigEntry({
      key: "default_provider",
      value: "openai",
      description: null,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    },);

    expect(entry.requires_restart,).toBe(true,);
    expect(entry.per_chat_overridable,).toBe(true,);
  });

  test("leaves unrelated keys unflagged", () => {
    const entry = decorateConfigEntry({
      key: "some_other_key",
      value: "x",
      description: null,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    },);

    expect(entry.requires_restart,).toBe(false,);
    expect(entry.per_chat_overridable,).toBe(false,);
  });
});

describe("EDITABLE_SYSTEM_CONFIG_KEYS", () => {
  test("names the four canonical flat system_config keys", () => {
    expect(EDITABLE_SYSTEM_CONFIG_KEYS,).toEqual({
      autorouteScenario: "autoroute_scenario",
      loreTokenBudget: "lore_token_budget",
      memoryTokenBudget: "memory_token_budget",
      modelRoles: "model_roles",
    },);
  });
});

describe("isSecretConfigKeyName", () => {
  test("treats token-budget keys as non-secret", () => {
    for (const key of ["lore_token_budget", "memory_token_budget", "loreTokenBudget", "memoryTokenBudget",]) {
      expect(isSecretConfigKeyName(key,),).toBe(false,);
    }
  });

  test("still classifies credential keys as secret", () => {
    for (const key of ["api_token", "password", "openai_api_key", "db.url", "imapPass", "smtpPass", "pass",]) {
      expect(isSecretConfigKeyName(key,),).toBe(true,);
    }
  });

  test("does not mistake a bypass flag for a credential", () => {
    for (const key of ["bypassHeader", "IDEMPOTENCY_BYPASS_HEADER",]) {
      expect(isSecretConfigKeyName(key,),).toBe(false,);
    }
  });
});

describe("validateEditableConfigValue", () => {
  test("rejects non-integers and out-of-bounds budgets with the stable message", () => {
    const expected = "Invalid lore_token_budget: expected an integer between 128 and 8192";
    for (const value of [Number.NaN, -1, 8193, "abc", 128.5, null,]) {
      expect(validateEditableConfigValue("lore_token_budget", value,),).toBe(expected,);
    }
  });

  test("accepts boundaries and leaves other editable keys untouched", () => {
    expect(validateEditableConfigValue("lore_token_budget", 128,),).toBeNull();
    expect(validateEditableConfigValue("memory_token_budget", "8192",),).toBeNull();
    expect(validateEditableConfigValue("autoroute_scenario", "chat",),).toBeNull();
    expect(validateEditableConfigValue("model_roles", "abc",),).toBeNull();
    expect(validateEditableConfigValue("api_token", "abc",),).toBeNull();
  });

  test("rejects ageGate.minimumAge values that would disable the age check", () => {
    const expected = "Invalid ageGate.minimumAge: expected an integer between 1 and 150";
    for (const value of [0, -1, 151, 18.5, "abc", "0", null,]) {
      expect(validateEditableConfigValue("ageGate.minimumAge", value,),).toBe(expected,);
    }

    expect(validateEditableConfigValue("ageGate.minimumAge", "18",),).toBeNull();
  });

  test("rejects unsupported ageGate.mode but accepts the service's modes", () => {
    const expected = "Invalid ageGate.mode: expected one of: none, self-declaration";
    for (const value of ["verification", "invalid", 18, null,]) {
      expect(validateEditableConfigValue("ageGate.mode", value,),).toBe(expected,);
    }

    for (const mode of SUPPORTED_AGE_GATE_MODES) {
      expect(validateEditableConfigValue("ageGate.mode", mode,),).toBeNull();
    }

    expect(validateEditableConfigValue("ageGate.mode", "self-declaration",),).toBeNull();
  });

  test("rejects non-boolean ageGate.enabled", () => {
    const expected = "Invalid ageGate.enabled: expected true or false";
    for (const value of ["yes", "1", "0", "", null, 1, {},]) {
      expect(validateEditableConfigValue("ageGate.enabled", value,),).toBe(expected,);
    }

    for (const value of [true, false, "true", "false",]) {
      expect(validateEditableConfigValue("ageGate.enabled", value,),).toBeNull();
    }
  });
});
