// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Single source of truth for notification-type icons and labels, shared by
 * the header bell/preferences (`user-notifications.ts`) and the full-page
 * notification center (`notification-center.ts`).
 */
import { t, } from "./i18n";

export const NOTIFICATION_TYPE_ICONS: Record<string, string> = {
  mention: "@",
  quest_update: "Q",
  item_offer: "$",
  world_event: "W",
  chat_invite: "→",
  character_update: "C",
  gm_action: "G",
  system: "i",
  blog_post: "B",
  blog_comment: "✎",
};

export const NOTIFICATION_TYPE_LABELS: Record<string, string> = {
  mention: t("notifications.typeMention",),
  quest_update: t("notifications.typeQuestUpdate",),
  item_offer: t("notifications.typeItemOffer",),
  world_event: t("notifications.typeWorldEvent",),
  chat_invite: t("notifications.typeChatInvite",),
  character_update: t("notifications.typeCharacterUpdate",),
  gm_action: t("notifications.typeGmAction",),
  system: t("notifications.typeSystem",),
  blog_post: t("notifications.typeBlogPost",),
  blog_comment: t("notifications.typeBlogComment",),
};

/** Per-type preference-toggle rows, derived from the shared label table. */
export function notificationTypeList(): { key: string; label: string }[] {
  return Array.from(
    Object.keys(NOTIFICATION_TYPE_LABELS,),
    (key,) => ({ key, label: NOTIFICATION_TYPE_LABELS[key] ?? key, }),
  );
}
