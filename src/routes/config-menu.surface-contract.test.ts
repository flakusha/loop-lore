// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pure data contract for the config surfaces: the admin/user catalogs, the
 * editable key maps and the settings PATCH allowlist must not drift apart.
 * No DB, HTTP, HTML parsing or production behavior is involved.
 */
import { expect, test, } from "bun:test";
import { validateEditableConfigValue, } from "../admin/config-keys";
import { buildConfigMenu, type ConfigMenuField, } from "../config/sections/menu";
import { EDITABLE_KEY_MAP, STANDALONE_KEYS, } from "../config/sections/menu-data";
import { SettingsUpdateAllowedKeys, } from "../validation/schemas/settings";

/** Allowlisted settings whose write path lives outside the config menu. */
const ELSEWHERE_SETTINGS_KEYS: Record<string, true> = {
  customInstructions: true, // API-only: no control on the settings page
  comfyUiModels: true, // managed by the ComfyUI local-model/admin flows
  workflowSelections: true, // settings > workflows writes via a dedicated endpoint
};

/** Editable keys with an explicit rule in validateEditableConfigValue, and a value it must reject. */
const CLASSIFIER_RULES: Record<string, unknown> = {
  lore_token_budget: "not-a-number",
  memory_token_budget: "not-a-number",
};

/**
 * Editable keys intentionally outside the shared classifier: each is parsed
 * or validated by its consumer (route handler or domain service), or is a
 * free-form value (provider/model/template id). This is the explicit
 * exemption the editability contract requires; a new editable control must
 * be classified here or in CLASSIFIER_RULES.
 */
const CONSUMER_VALIDATED: Record<string, true> = {
  archive_retention_days: true,
  auto_moderation: true,
  autoroute_scenario: true,
  default_model: true,
  default_provider: true,
  log_retention_days: true,
  max_flags_before_hide: true,
  max_sessions_per_user: true,
  max_upload_size_bytes: true,
  memory_keyphrase_recall: true,
  memory_keyphrase_recall_limit: true,
  model_roles: true,
  profanity_filter: true,
  registration_open: true,
  session_timeout_hours: true,
  spam_detection: true,
  wardrobe_loadout_bridge: true,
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

test("every editable admin field has a validation path or an explicit exemption", () => {
  const editableKeys = new Set(
    buildConfigMenu(true,)
      .flatMap((section,) => section.fields)
      .filter((field,) => field.editable)
      .map((field,) => field.key),
  );

  for (const [key, bad,] of Object.entries(CLASSIFIER_RULES,)) {
    expect(editableKeys.has(key,), `classifier rule for non-editable ${key}`,).toBe(true,);
    expect(validateEditableConfigValue(key, bad,), `${key} accepted ${String(bad,)}`,).not.toBeNull();
  }

  for (const key of Object.keys(CONSUMER_VALIDATED,)) {
    expect(editableKeys.has(key,), `exemption for non-editable ${key}`,).toBe(true,);
    expect(CLASSIFIER_RULES[key], `exemption ${key} duplicates a classifier rule`,).toBeUndefined();
  }

  for (const key of editableKeys) {
    expect(
      CLASSIFIER_RULES[key] !== undefined || CONSUMER_VALIDATED[key] === true,
      `editable ${key} has no validation path; add a classifier rule or an explicit exemption`,
    ).toBe(true,);
  }
});
