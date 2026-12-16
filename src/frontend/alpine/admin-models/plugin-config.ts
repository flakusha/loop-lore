// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Per-plugin configuration editor state (Admin → Plugins, W07).
 *
 * Talks to the shipped plugin config routes in src/routes/plugins/config.ts:
 *   GET /api/v1/plugins/:name/config — `{config, form}`
 *   PUT /api/v1/plugins/:name/config — replaces the override object with a JSON
 *        object and returns `{config}` (write-only fields redacted).
 *
 * PUT replaces the whole override object, so untouched write-only keys are
 * omitted, redaction markers are never sent back as secrets, and an existing
 * secret is kept only when the admin explicitly re-enters it.
 */

import { isRecord, } from "../../../utils";
import { t, } from "../i18n";
import { safeJsonParse, safeJsonStringify, } from "../json";

/** Mirrors REDACTED_MARKER in src/integrations/secrets.ts. */
const REDACTED_MARKER = "[REDACTED]";

/** Control kind chosen for a returned form field. */
export type PluginConfigControl = "password" | "boolean" | "number" | "string" | "json";

/** A form field from GET with the rendered control kind derived client-side. */
export interface PluginConfigField {
  key: string;
  type: string;
  required: boolean;
  writeOnly: boolean;
  hasDefault: boolean;
  control: PluginConfigControl;
}

/** Result of validating the edited form into a PUT override object. */
export type BuildPluginConfigResult =
  | { ok: true; payload: Record<string, unknown> }
  | { ok: false; fieldErrors: Record<string, string>; error?: string };

/**
 * Pick the control for a returned field type.
 * @param type - JSON-schema type string from the form entry.
 * @param writeOnly - Whether the field is a secret.
 * @returns {PluginConfigControl}
 */
export function pluginConfigControl(type: string, writeOnly: boolean,): PluginConfigControl {
  if (writeOnly) { return "password"; }
  if (type === "boolean") { return "boolean"; }
  if (type === "number" || type === "integer") { return "number"; }
  if (type === "string") { return "string"; }
  return "json";
}

/**
 * Map the server's `form` entries into editable fields.
 * @param form - Raw `form` property from GET (may be malformed).
 * @returns {PluginConfigField[]}
 */
export function mapPluginConfigFields(form: unknown,): PluginConfigField[] {
  if (!Array.isArray(form,)) { return []; }
  const fields: PluginConfigField[] = [];
  for (const raw of form) {
    if (!isRecord(raw,) || typeof raw.key !== "string" || raw.key === "") { continue; }
    const type = typeof raw.type === "string" ? raw.type : "string";
    const writeOnly = raw.writeOnly === true;
    fields.push({
      key: raw.key,
      type,
      required: raw.required === true,
      writeOnly,
      hasDefault: raw.hasDefault === true,
      control: pluginConfigControl(type, writeOnly,),
    },);
  }

  return fields;
}

function formatFieldValue(field: PluginConfigField, value: unknown,): string {
  if (field.control === "boolean") {
    if (value === true || value === "true") { return "true"; }
    if (value === false || value === "false") { return "false"; }
    return "";
  }

  if (field.control === "number") {
    if (typeof value === "number") { return String(value,); }
    return typeof value === "string" ? value : "";
  }

  if (field.control === "json") {
    const stringified = safeJsonStringify(value, 2,);
    return stringified.ok ? stringified.value : "";
  }

  return typeof value === "string" ? value : value === null || value === undefined ? "" : String(value,);
}

function hasStoredKey(config: Record<string, unknown>, key: string,): boolean {
  return Object.prototype.hasOwnProperty.call(config, key,) && config[key] !== undefined;
}

/** Recursively detect the redaction sentinel so it can never be resubmitted. */
function containsRedactedMarker(value: unknown,): boolean {
  if (value === REDACTED_MARKER) { return true; }
  if (Array.isArray(value,)) { return value.some(containsRedactedMarker,); }
  if (isRecord(value,)) { return Object.values(value,).some(containsRedactedMarker,); }
  return false;
}

/**
 * Seed form controls from the redacted config returned by GET.
 * Write-only values stay blank; existence is tracked separately.
 * @param fields - Mapped form fields.
 * @param config - Redacted stored config from GET.
 * @returns Values and existing-key flags keyed by field key.
 */
export function initializePluginConfigValues(
  fields: PluginConfigField[],
  config: Record<string, unknown>,
): { values: Record<string, string>; existing: Record<string, boolean> } {
  const values: Record<string, string> = {};
  const existing: Record<string, boolean> = {};
  for (const field of fields) {
    const present = hasStoredKey(config, field.key,);
    existing[field.key] = present;
    if (field.control === "password") {
      values[field.key] = "";
      continue;
    }

    values[field.key] = present ? formatFieldValue(field, config[field.key],) : "";
  }

  return { values, existing, };
}

/**
 * Validate the edited controls and build the PUT override object.
 * Untouched write-only keys and blank secrets are omitted; redaction markers
 * are never submitted; keys outside the schema form are preserved as stored.
 * @param fields - Mapped form fields.
 * @param storedConfig - Config returned by GET.
 * @param values - Current control values.
 * @returns {BuildPluginConfigResult}
 */
export function buildPluginConfigPayload(
  fields: PluginConfigField[],
  storedConfig: Record<string, unknown>,
  values: Record<string, string>,
): BuildPluginConfigResult {
  const payload: Record<string, unknown> = {};
  const formKeys = new Set(fields.map((field,) => field.key),);
  for (const [key, value,] of Object.entries(storedConfig,)) {
    if (!formKeys.has(key,)) { payload[key] = value; }
  }

  const fieldErrors: Record<string, string> = {};
  for (const field of fields) {
    const raw = values[field.key] ?? "";
    let error = "";
    let included = false;

    if (field.control === "password") {
      if (raw !== "" && raw !== REDACTED_MARKER) {
        payload[field.key] = raw;
        included = true;
      }
    } else if (field.control === "boolean") {
      if (raw !== "") {
        if (raw === "true") {
          payload[field.key] = true;
          included = true;
        } else if (raw === "false") {
          payload[field.key] = false;
          included = true;
        } else {
          error = t("admin.pluginConfig.invalidValue",);
        }
      }
    } else if (field.control === "number") {
      if (raw.trim() !== "") {
        const parsed = Number(raw,);
        if (!Number.isFinite(parsed,) || (field.type === "integer" && !Number.isInteger(parsed,))) {
          error = t("admin.pluginConfig.invalidNumber",);
        } else {
          payload[field.key] = parsed;
          included = true;
        }
      }
    } else if (field.control === "string") {
      if (raw !== "") {
        payload[field.key] = raw;
        included = true;
      }
    } else if (raw.trim() !== "") {
      const parsed = safeJsonParse(raw,);
      if (!parsed.ok) {
        error = t("admin.pluginConfig.invalidJson",);
      } else if (field.type === "array" && !Array.isArray(parsed.value,)) {
        error = t("admin.pluginConfig.invalidArray",);
      } else if (
        field.type === "object" &&
        (typeof parsed.value !== "object" || parsed.value === null || Array.isArray(parsed.value,))
      ) {
        error = t("admin.pluginConfig.invalidObject",);
      } else {
        payload[field.key] = parsed.value;
        included = true;
      }
    }

    if (error !== "") {
      fieldErrors[field.key] = error;
    } else if (
      field.required && !included && !field.hasDefault &&
      !(field.control === "password" && hasStoredKey(storedConfig, field.key,))
    ) {
      // The server preserves a stored write-only value the body omits, so an
      // existing secret satisfies `required` without re-entry.
      fieldErrors[field.key] = t("admin.pluginConfig.required",);
    }
  }

  const unknownMarkerErrors: string[] = [];
  for (const [key, value,] of Object.entries(payload,)) {
    if (!containsRedactedMarker(value,)) { continue; }
    const message = t("admin.pluginConfig.redactedMarker", { key, },);
    if (formKeys.has(key,)) {
      fieldErrors[key] = message;
    } else if (!unknownMarkerErrors.includes(message,)) {
      unknownMarkerErrors.push(message,);
    }
  }

  const formError = unknownMarkerErrors.join(" ",);
  if (Object.keys(fieldErrors,).length > 0 || formError !== "") {
    return formError === ""
      ? { ok: false, fieldErrors, }
      : { ok: false, fieldErrors, error: formError, };
  }

  return { ok: true, payload, };
}
