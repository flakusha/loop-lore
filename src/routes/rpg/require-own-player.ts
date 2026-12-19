// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { forbiddenResponse, requireUserId, } from "../http-utils";

/**
 * Require `playerId` to equal the authenticated user; returns userId string
 * on success, else a Response.
 * @param ctx
 * @param playerId
 */
export function requireOwnPlayer(ctx: unknown, playerId: string,): string | Response {
  const userId = requireUserId(ctx,);
  if (typeof userId !== "string") { return userId; }
  if (playerId !== userId) { return forbiddenResponse(); }
  return userId;
}
