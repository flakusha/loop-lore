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
 * Body schema for PATCH /api/settings — DOCUMENTATION ONLY. The route
 * cannot wire this in as its body schema because TypeBox's
 * `additionalProperties: false` strips unknown keys silently rather than
 * rejecting them; the runtime allowlist check in `handleUpdateSettings`
 * must see every key the client sent. Shape and constraints come from the
 * same registry as the allowlist.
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
