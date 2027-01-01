// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Composer writability: fe mirror of the write-route membership gate. */
export interface ChatCoreWritabilityState {
  /**
   * Whether the current viewer may write to the active chat (admin.chat,
   * chat owner, or chat participant — mirrors `checkChatMembership`). False
   * while the membership signals are still loading.
   */
  readonly canWriteToChat: boolean;
}
