// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/chat/invites/to-row-core.ts
//
// Shared invite row-field mapping used by chat and world invite portals.

import type { InviteStatus, } from "../../db/enums";

/** Common DB columns shared by `chat_invites` and `world_invites`. */
export interface InviteDbRowBase {
  id: string;
  code: string;
  created_by: string | null;
  created_at: string;
  expires_at: string | null;
  max_uses: number | null;
  uses: number;
  status: InviteStatus;
}

/** Mapped common invite fields (scope id added by each portal). */
export interface InviteBaseRow {
  id: string;
  code: string;
  createdBy: string | null;
  createdAt: string;
  expiresAt: string | null;
  maxUses: number | null;
  uses: number;
  status: InviteStatus;
}

/**
 * Map common invite DB columns to the shared row shape.
 * @param row
 * @returns Common invite fields.
 */
export function toInviteBaseRow(row: InviteDbRowBase,): InviteBaseRow {
  return {
    id: row.id,
    code: row.code,
    createdBy: row.created_by,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    maxUses: row.max_uses,
    uses: row.uses,
    status: row.status,
  };
}
