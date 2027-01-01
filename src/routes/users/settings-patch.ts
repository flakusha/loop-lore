// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeJsonStringify, } from "../../utils";
import { settingsBodyRejection, } from "../../validation/schemas";
import { HttpStatus, jsonError, } from "../http-utils";

/**
 * Validate a profile PUT's settings blob and reject an empty update patch.
 * Mutates `updates` with the serialized settings when present.
 * @param settings - request body `settings` value
 * @param updates - accumulated users-table column updates
 * @returns an error response when validation fails, else null
 */
export function prepareUserProfilePatch(
  settings: unknown,
  updates: Record<string, unknown>,
): Response | null {
  if (settings) {
    if (typeof settings !== "object" || Array.isArray(settings,)) {
      return jsonError({ message: "settings must be an object", status: HttpStatus.BadRequest, },);
    }

    // Whole-blob writes obey the same allowlist and value shapes.
    const rejection = settingsBodyRejection(settings as Record<string, unknown>,);
    if (rejection) { return rejection; }

    const settingsResult = safeJsonStringify(settings,);
    if (!settingsResult.ok) {
      return jsonError({ message: "Invalid settings data", status: HttpStatus.BadRequest, },);
    }

    updates.settings = settingsResult.value;
  }

  // An empty patch would compile to `UPDATE users SET  WHERE …` —
  // reject it instead of issuing invalid SQL.
  if (Object.keys(updates,).length === 0) {
    return jsonError({ message: "No fields to update", status: HttpStatus.BadRequest, },);
  }

  return null;
}
