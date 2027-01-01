// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /reunite — merge a split branch chat back into this chat (C7).
 *
 *   /reunite <secondaryChatId>
 *
 * The secondary chat's messages are copied here in chronological order,
 * its participants are merged (deduplicated), and the secondary is
 * archived. `reuniteChats` requires the caller to own BOTH chats.
 *
 * Ownership: the service's `created_by === actorId` guard applies, with the
 * session user (`ctx.userId`) as the actor — never a client-supplied id.
 */
import { reuniteChats, } from "../../chat/service/split";
import { ChatParticipantRole, } from "../../db/enums";
import { sys, } from "./i18n/system-message";
import { type CommandResult, registerCommand, } from "./registry";

registerCommand("reunite", async (args, ctx,): Promise<CommandResult> => {
  const db = ctx.db;
  if (!db) {
    return sys("assistant.reunite.noDatabase",);
  }

  const userId = ctx.userId;
  if (!userId) {
    return sys("assistant.reunite.noUser",);
  }

  const secondaryChatId = (args[0] ?? "").trim();
  if (!secondaryChatId) {
    return sys("assistant.reunite.usage",);
  }

  const result = await reuniteChats(db, {
    primaryChatId: ctx.chatId,
    secondaryChatId,
    actorId: userId,
  },);

  if ("code" in result) {
    return sys("assistant.reunite.failed", { error: result.message, },);
  }

  return sys(
    result.mergedMessageCount === 1 ? "assistant.reunite.mergedOne" : "assistant.reunite.mergedMany",
    { count: result.mergedMessageCount, chat: secondaryChatId, },
    {
      action: "party-reunited",
      actionPayload: {
        primaryChatId: ctx.chatId,
        secondaryChatId,
        mergedMessageCount: result.mergedMessageCount,
      },
    },
  );
}, { requiredRole: ChatParticipantRole.Owner, capabilities: ["write-chat",], },);
