// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /quest — Manage quests for the current chat/world.
 *
 * Subcommands:
 *   /quest list       — List active quests
 *   /quest create     — Create a quest from description
 *   /quest status     — Show quest status
 *   /quest complete   — Mark a quest as complete
 */

import { sql, } from "kysely";
import { registerContentVersion, } from "../../db/content-version";
import { QuestStatus, QuestType, } from "../../db/enums-story";
import { checkQuestsEnabled, } from "../../story/quest-engine/gate";
import { awardQuestCompletionXp, } from "../../story/quest-engine/xp";
import { requireQuestTransition, } from "../../story/shared/story-utils";
import { uid, } from "../../utils";
import { containsPattern, } from "../lore/query";
import { msg, sys, } from "./i18n/system-message";
import { type CommandResult, registerCommand, type SystemMessageParam, } from "./registry";

/** Status labels for the status report, keyed by the persisted quest status. */
const QUEST_STATUS_KEYS: Readonly<Record<string, string>> = {
  offered: "assistant.quest.statusOffered",
  active: "assistant.quest.statusActive",
  completed: "assistant.quest.statusCompleted",
  failed: "assistant.quest.statusFailed",
  abandoned: "assistant.quest.statusAbandoned",
};

/** The quest status label, or the raw status when it has no catalog entry. */
function questStatusLabel(status: string,): SystemMessageParam {
  const key = QUEST_STATUS_KEYS[status];
  return key === undefined ? status : msg(key,);
}

// Base `content_version` 0 projection for `quests` (columns added by migration
// 034). Declared beside the module that creates and completes quests.
registerContentVersion("quests", 0, [
  "world_id",
  "name",
  "description",
  "type",
  "category",
  "rewards",
  "narrative_hooks",
  "config",
],);

registerCommand("quest", async (args, ctx,): Promise<CommandResult> => {
  const action = (args[0] || "list").toLowerCase();
  const db = ctx.db;
  if (!db) {
    return sys("assistant.quest.noDatabase",);
  }

  // Resolve world from the active chat (chat.world_id), not the chat type
  const worldId = ctx.activeChat?.worldId ?? "default";

  const gate = await checkQuestsEnabled(db, worldId,);
  if (!gate.allowed) {
    return {
      systemMessage: `**RPG not enabled:** ${gate.reason ?? "this mechanic is disabled"}.`,
      handled: true,
    };
  }

  switch (action) {
    case "list": {
      const quests = await db
        .selectFrom("quests",)
        .where("world_id", "=", worldId,)
        .where("status", "=", QuestStatus.Active,)
        .orderBy("priority", "desc",)
        .select(["id", "name", "description", "progress", "target",],)
        .execute();

      if (quests.length === 0) {
        return sys("assistant.quest.listEmpty",);
      }

      const questList = quests.map((q,) =>
        msg("assistant.quest.row", {
          name: q.name,
          progress: q.target > 0 ? msg("assistant.quest.progress", { progress: q.progress, target: q.target, },) : "",
          desc: q.description ? msg("assistant.quest.rowDesc", { desc: q.description.slice(0, 100,), },) : "",
        },)
      );

      return sys("assistant.quest.list", { count: quests.length, lines: questList, }, {
        action: "list-quests",
        actionPayload: { quests, },
      },);
    }

    case "create": {
      const description = args.slice(1,).join(" ",).trim();
      if (!description) {
        return sys("assistant.quest.createUsage",);
      }

      const id = uid();
      await db
        .insertInto("quests",)
        .values({
          id,
          world_id: worldId,
          creator_id: ctx.userId ?? "",
          name: description.slice(0, 100,),
          description,
          type: QuestType.Discovery,
          status: QuestStatus.Active,
          priority: 50,
          config: "{}",
          progress: 0,
          target: 1,
          rewards: "[]",
          narrative_hooks: "[]",
        },)
        .execute();

      return sys("assistant.quest.created", { name: description.slice(0, 100,), }, {
        action: "create-quest",
        actionPayload: { id, description, },
      },);
    }

    case "status": {
      const questName = args.slice(1,).join(" ",).trim();
      if (!questName) {
        return sys("assistant.quest.statusUsage",);
      }

      const quest = await db
        .selectFrom("quests",)
        .where("world_id", "=", worldId,)
        .where(sql<boolean>`name like ${containsPattern(questName,)} escape '\\'`,)
        .select(["id", "name", "description", "status", "progress", "target",],)
        .executeTakeFirst();

      if (!quest) {
        return sys("assistant.quest.notFound", { name: questName, },);
      }

      return sys("assistant.quest.status", {
        name: quest.name,
        status: questStatusLabel(quest.status,),
        progress: quest.target > 0
          ? msg("assistant.quest.statusProgress", {
            progress: quest.progress,
            target: quest.target,
            percent: Math.round(quest.progress / quest.target * 100,),
          },)
          : "",
        description: quest.description ?? msg("assistant.quest.noDescription",),
      }, { action: "quest-status", actionPayload: { quest, }, },);
    }

    case "complete": {
      const questName = args.slice(1,).join(" ",).trim();
      if (!questName) {
        return sys("assistant.quest.completeUsage",);
      }

      const quest = await db
        .selectFrom("quests",)
        .where("world_id", "=", worldId,)
        .where(sql<boolean>`name like ${containsPattern(questName,)} escape '\\'`,)
        .where("status", "=", QuestStatus.Active,)
        .select(["id", "name", "creator_id", "world_id", "category",],)
        .executeTakeFirst();

      if (!quest) {
        return sys("assistant.quest.activeNotFound", { name: questName, },);
      }

      await requireQuestTransition(db, quest.id, QuestStatus.Completed,);

      await db
        .updateTable("quests",)
        .set({
          status: QuestStatus.Completed,
          progress: 1,
          target: 1,
          completed_at: new Date().toISOString(),
        },)
        .where("id", "=", quest.id,)
        .execute();

      // Completion XP rides the shared pipeline; the leg is best-effort and
      // idempotent per quest id, so a replay of this command cannot double-pay.
      await awardQuestCompletionXp(db, quest,);

      return sys("assistant.quest.completed", { name: quest.name, }, {
        action: "complete-quest",
        actionPayload: { id: quest.id, name: quest.name, },
      },);
    }

    default: {
      return sys("assistant.quest.usage",);
    }
  }
}, { capabilities: ["write-world", "write-character", "cross-user",], },);
