// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import { NotificationStatus, } from "../../db/enums-core";
import type { DB, } from "../../db/schema";
import { getChildLogger, } from "../../logger";
import { safeJsonStringify, uid, } from "../../utils";
import { getPrefs, } from "./prefs";
import type { NotificationInput, NotificationRecord, NotificationRow, } from "./types";

/**
 * @param r
 */
function mapRow(r: NotificationRow,): NotificationRecord {
  return {
    id: r.id,
    userId: r.user_id,
    type: r.type,
    title: r.title,
    body: r.body,
    link: r.link,
    read: r.read,
    data: r.data,
    createdAt: r.created_at,
  };
}

/**
 * Create a notification, skipping when the type is disabled for the user or
 * when the linked world is muted.
 * @param db
 * @param input
 * @returns {Promise<void>}
 */
export async function createNotification(
  db: Kysely<DB>,
  input: NotificationInput,
): Promise<void> {
  const prefs = await getPrefs(db, input.userId,);
  if (!prefs.enabled[input.type]) { return; }
  if (input.worldId && prefs.mutedWorlds.includes(input.worldId,)) { return; }

  const encoded = input.data ? safeJsonStringify(input.data,) : null;
  if (encoded && !encoded.ok) {
    // Never drop the payload silently: the stored row would look like a
    // notification with no data and nothing would point at the failure.
    getChildLogger("notifications",)?.warn("Notification data could not be serialized", {
      userId: input.userId,
      type: input.type,
      error: encoded.error.message,
    },);
  }

  await db
    .insertInto("notifications",)
    .values({
      id: uid(),
      user_id: input.userId,
      type: input.type,
      title: input.title,
      body: input.body ?? null,
      link: input.link ?? null,
      read: NotificationStatus.Unread,
      data: encoded?.ok ? encoded.value : null,
      created_at: new Date().toISOString(),
    },)
    .execute();
}

/**
 * Newest-first list, optionally unread only.
 * @param db
 * @param userId
 * @param unreadOnly
 * @returns {Promise<NotificationRecord[]>}
 */
export async function listNotifications(
  db: Kysely<DB>,
  userId: string,
  unreadOnly = false,
): Promise<NotificationRecord[]> {
  let query = db.selectFrom("notifications",).selectAll().where("user_id", "=", userId,);
  if (unreadOnly) { query = query.where("read", "=", NotificationStatus.Unread,); }
  const rows = await query.orderBy("created_at", "desc",).limit(50,).execute();
  return Array.from(rows, (row,) => mapRow(row,),);
}

/**
 * Count of unread notifications for a user.
 * @param db
 * @param userId
 * @returns {Promise<number>}
 */
export async function getUnreadCount(db: Kysely<DB>, userId: string,): Promise<number> {
  const row = await db
    .selectFrom("notifications",)
    .select((eb,) => eb.fn.countAll<number>().as("count",))
    .where("user_id", "=", userId,)
    .where("read", "=", NotificationStatus.Unread,)
    .executeTakeFirst();

  return row?.count ?? 0;
}

/**
 * Mark a single notification read (ownership-checked).
 * @param db
 * @param id
 * @param userId
 * @returns {Promise<boolean>} whether a row was updated; false when the
 * notification is missing or owned by another user.
 */
export async function markNotificationRead(
  db: Kysely<DB>,
  id: string,
  userId: string,
): Promise<boolean> {
  const result = await db
    .updateTable("notifications",)
    .set({ read: NotificationStatus.Read, },)
    .where("id", "=", id,)
    .where("user_id", "=", userId,)
    .executeTakeFirst();

  return Number(result?.numUpdatedRows ?? 0,) > 0;
}

/**
 * Mark every notification read for a user.
 * @param db
 * @param userId
 * @returns {Promise<void>}
 */
export async function markAllNotificationsRead(
  db: Kysely<DB>,
  userId: string,
): Promise<void> {
  await db
    .updateTable("notifications",)
    .set({ read: NotificationStatus.Read, },)
    .where("user_id", "=", userId,)
    .where("read", "=", NotificationStatus.Unread,)
    .execute();
}

/**
 * Delete a notification (ownership-checked).
 * @param db
 * @param id
 * @param userId
 * @returns {Promise<boolean>} whether a row was deleted
 */
export async function deleteNotification(
  db: Kysely<DB>,
  id: string,
  userId: string,
): Promise<boolean> {
  const result = await db
    .deleteFrom("notifications",)
    .where("id", "=", id,)
    .where("user_id", "=", userId,)
    .executeTakeFirst();

  return Number(result?.numDeletedRows ?? 0,) > 0;
}

/**
 * Build the `[Recent Events]` block injected into the LLM prompt so
 * characters stay aware of off-screen activity. Returns "" when empty.
 * @param db
 * @param userId
 * @param chatId
 * @returns {Promise<string>}
 */
export async function buildRecentEvents(
  db: Kysely<DB>,
  userId: string,
  chatId?: string,
): Promise<string> {
  let query = db.selectFrom("notifications",).selectAll().where("user_id", "=", userId,);
  if (chatId) {
    const link = chatId.startsWith("/",) ? chatId : `/chat/${chatId}`;
    query = query.where("link", "=", link,);
  }

  const rows = await query.orderBy("created_at", "desc",).limit(5,).execute();
  if (rows.length === 0) { return ""; }
  const lines = Array.from(rows, (r,) => {
    const bodyPart = r.body ? `: ${r.body}` : "";
    return `- ${r.title}${bodyPart}`;
  },);

  return `[Recent Events]\n${lines.join("\n",)}`;
}
