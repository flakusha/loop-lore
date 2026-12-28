// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { type PermissionGuardCtx, requirePermissionUserId, } from "../http-utils";

/**
 * Elysia inferred context omits the auth fields derive adds at runtime.
 * Cast once here; handlers stay typed.
 */
export function authorize(ctx: unknown,) {
  return requirePermissionUserId(ctx as PermissionGuardCtx, "admin.system",);
}
