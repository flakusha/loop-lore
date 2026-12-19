// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** A discoverable chat already present at the selected location. */
export interface LocationJoinableChat {
  chatId: string;
  chatName: string;
  participantCount: number;
  lastActiveAt: string | null;
}

/**
 * Normalize the joinable-chats response payload into typed rows.
 *
 * Accepts either a bare array or an envelope with a `data` array; unknown or
 * missing fields degrade to empty strings / zero / null rather than throwing.
 * Pure: no fetch, no state, no logging.
 *
 * @param body - decoded JSON payload (non-null; the caller rejects null)
 * @returns the normalized joinable chats
 */
export function normalizeJoinableChats(body: unknown,): LocationJoinableChat[] {
  const data = Array.isArray(body,)
    ? body
    : (body as { data?: unknown[] } | null)?.data ?? [];

  return Array.from(data as Record<string, unknown>[], (r,) => ({
    chatId: r.chatId as string,
    chatName: r.chatName as string,
    participantCount: (r.participantCount as number) ?? 0,
    lastActiveAt: (r.lastActiveAt as string | null) ?? null,
  }),);
}
