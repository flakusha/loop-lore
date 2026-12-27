// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Composer writability (fe mirror of the write-route membership gate) ──
//
// The backend chat write routes (send, attach, ai-action, forward,
// transcribe, annotations, translations) all run `checkChatMembership`:
// admin.chat holders, chat owners, or chat participants may write — everyone
// else gets the not_found error. The chat detail surface is readable for
// public chats, so a non-member viewer used to see an enabled composer and
// hit that 404 on send. This slice mirrors the same predicate client-side so
// the composer can disable itself with a visible reason instead.
//
// Signal source (existing state, no new endpoint): `_participants` is
// refreshed per chat switch in `_selectChatInner` (chat/world.ts) and
// `_owners` is fetched alongside it; `created_by` rides the chat list rows;
// `userRole`/`__USER_ID` come from the session bootstrap. All three load
// asynchronously, so the getter reads `false` while unknown — the composer
// stays disabled until the membership signal lands.
import { can, } from "../../users/permissions";
import type { ChatState, } from "./types";

export const chatWritability: Partial<ChatState> & ThisType<ChatState> = {
  /**
   * Whether the current viewer may write to the active chat. Mirrors the
   * backend `checkChatMembership` predicate (admin.chat, chat owner, or chat
   * participant). False while the membership signals are still loading, so
   * the composer never flashes enabled.
   * @returns {boolean}
   */
  get canWriteToChat(): boolean {
    if (!this.activeChat) { return false; }
    if (can(this.userRole, "admin.chat",)) { return true; }

    const userId = typeof globalThis.__USER_ID === "string" ? globalThis.__USER_ID : null;
    if (!userId) { return false; }

    if (this._owners?.includes(userId,)) { return true; }
    if (this.currentChat?.created_by === userId) { return true; }

    return (this._participants ?? []).some((p,) => p.actor_id === userId);
  },
};
