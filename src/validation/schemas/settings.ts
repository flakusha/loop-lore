// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Settings route validation schema.
 *
 * Closed allowlist for PATCH /api/settings: any client-supplied key outside
 * `SettingsUpdateAllowedKeys` is rejected with 400 BAD_REQUEST, never silently
 * merged (BUG-patch-settings-endpoint-has-no-key-allowlist). TypeBox strips
 * unknown keys when `additionalProperties: false` is set on the body schema,
 * so the route layer performs its own key check before merging — the schema
 * here is documentation + shape-level validation; the runtime allowlist is
 * authoritative.
 */

import type { TSchema, } from "@sinclair/typebox";
import { Value, } from "@sinclair/typebox/value";
import { t, } from "elysia";
import { USER_SETTINGS, type UserSettingDescriptor, } from "../../../packages/core/src/config/sections/user-settings";
import { ComfyUIModelSelectionSchema, } from "./comfyui-models";

// ── Settings update keys (closed allowlist) ─────────────────

/**
 * Closed PATCH /api/settings allowlist, derived from the user-settings
 * registry. The runtime key check remains authoritative; this list just
 * exposes the same canonical keys to the route layer.
 */
export const SettingsUpdateAllowedKeys: readonly string[] = USER_SETTINGS.map(
  (descriptor,) => descriptor.key,
);

/** */
export type SettingsUpdateKey = (typeof SettingsUpdateAllowedKeys)[number];

/**
 * Keys in `body` that are outside the closed allowlist (RA-03). Shared by all
 * five settings write paths so none of them can silently merge a new key.
 * @param body - client-supplied settings object
 * @returns rejected key names
 */
export function rejectedSettingsKeys(body: Record<string, unknown>,): string[] {
  return Object.keys(body,).filter(
    (key,) => !(SettingsUpdateAllowedKeys as readonly string[]).includes(key,),
  );
}

/**
 * The 400 envelope for a rejected key set, identical on every write path.
 * Kept here so the validation layer does not import from `routes/`.
 * @param rejectedKeys
 * @returns Response
 */
export function settingsKeysRejectedResponse(rejectedKeys: string[],): Response {
  return Response.json(
    {
      error: "Unknown settings keys are not allowed",
      code: "BAD_REQUEST",
      details: { rejectedKeys, allowedKeys: [...SettingsUpdateAllowedKeys,], },
      meta: { api_version: "1", },
    },
    { status: 400, },
  );
}

/**
 * Body schema for settings writes, derived from the user-settings registry.
 * The routes cannot wire it in as their body schema because TypeBox's
 * `additionalProperties: false` strips unknown keys silently rather than
 * rejecting them; the runtime allowlist check must see every key the client
 * sent. They instead enforce the per-key constraints via
 * `invalidSettingsValueKeys`, which checks each supplied key against this
 * schema.
 * @param descriptor - registry entry describing one user setting
 * @returns TypeBox schema for that setting's value
 */
function valueSchema(descriptor: UserSettingDescriptor,) {
  const key = t.String({ maxLength: 256, },);
  switch (descriptor.type) {
    case "boolean": return t.Boolean();
    case "number": return descriptor.integer
      ? t.Integer({ maximum: descriptor.maximum, minimum: descriptor.minimum, },)
      : t.Number({ maximum: descriptor.maximum, minimum: descriptor.minimum, },);
    case "enum": return t.UnionEnum([...(descriptor.options ?? []),] as [string, ...string[]],);
    case "string": return descriptor.nullable
      ? t.Union([t.String({ maxLength: descriptor.maxLength, },), t.Null(),],)
      : t.String({ maxLength: descriptor.maxLength, },);
    case "object":
      if (descriptor.recordValue === "boolean") { return t.Record(key, t.Boolean(), { maxProperties: 256, },); }
      if (descriptor.recordValue === "comfyUiModel") {
        return t.Record(key, ComfyUIModelSelectionSchema, { maxProperties: 256, },);
      }

      if (descriptor.recordValue === "string") {
        return t.Record(key, t.String({ maxLength: 1024, },), { maxProperties: 256, },);
      }

      return t.Record(key, t.Unknown(), { maxProperties: 256, },);
  }
}

export const SettingsUpdateBody = t.Object(
  Object.fromEntries(
    USER_SETTINGS.map((descriptor,) => [descriptor.key, t.Optional(valueSchema(descriptor),),],),
  ),
  { additionalProperties: false, },
);

/**
 * Registry-declared value violations for a settings write body. Unknown keys
 * are not reported here (the closed allowlist rejects them separately with its
 * own envelope), so this only judges keys the registry describes.
 * @param body - client-supplied settings object
 * @returns names of keys whose value violates the registry contract
 */
export function invalidSettingsValueKeys(body: Record<string, unknown>,): string[] {
  const properties: Record<string, TSchema> = SettingsUpdateBody.properties;
  return Object.entries(body,)
    .filter(([key, value,],) => {
      const schema = properties[key];
      return schema !== undefined && !Value.Check(schema, value,);
    })
    .map(([key,],) => key);
}

/**
 * The 400 envelope for registry-declared value violations, matching the
 * envelope the per-key handler checks returned before they were folded into
 * the shared validator.
 * @param invalidKeys - keys whose values failed validation
 * @returns Response
 */
export function settingsValuesRejectedResponse(invalidKeys: string[],): Response {
  return Response.json(
    {
      error: "Invalid settings values",
      code: "validation_error",
      details: { invalidKeys, },
      meta: { api_version: "1", },
    },
    { status: 400, },
  );
}

/**
 * Reject a settings write body that carries keys outside the closed allowlist
 * or values that violate the registry contract. Shared by every settings write
 * path so the two rejections keep one envelope and one order.
 * @param body - client-supplied settings object
 * @returns the 400 Response, or null when the body is acceptable
 */
export function settingsBodyRejection(body: Record<string, unknown>,): Response | null {
  const rejectedKeys = rejectedSettingsKeys(body,);
  if (rejectedKeys.length > 0) { return settingsKeysRejectedResponse(rejectedKeys,); }
  const invalidKeys = invalidSettingsValueKeys(body,);
  if (invalidKeys.length > 0) { return settingsValuesRejectedResponse(invalidKeys,); }
  return null;
}
