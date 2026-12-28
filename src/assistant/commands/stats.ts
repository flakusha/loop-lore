// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/assistant/commands/stats.ts
//
// /stats — Show the current character's RPG statistics.
//
// Character resolution (proposed model):
//   1. The impersonated character (chat_participants.impersonate_actor_id),
//      if the caller is currently impersonating someone.
//   2. Otherwise the first non-user participant in the chat — the character
//      the user is talking to (mirrors auto-gen `resolveActor` single-chat).
//
// Falls back to a helpful message when no character can be resolved or no
// `character_stats` row exists yet (stats are created lazily on first use).

import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { getCharacterStats, } from "../../rpg/service";
import { msg, sys, } from "./i18n/system-message";
import { type CommandResult, registerCommand, type SystemMessageDescriptor, } from "./registry";

registerCommand("stats", async (_args, ctx,): Promise<CommandResult> => {
  const db = ctx.db;
  if (!db) {
    return sys("assistant.stats.noDatabase",);
  }

  const resolved = await resolveStatCharacter(db, ctx.chatId, ctx.userId ?? "",);

  if (!resolved.characterId) {
    return sys("assistant.stats.noCharacter",);
  }

  const stats = await getCharacterStats({ database: db, }, resolved.characterId,);
  if (!stats) {
    return sys("assistant.stats.noStats", { name: resolved.characterName, },);
  }

  return sys(statsReport(resolved.characterName, stats,), {
    action: "show-stats",
    actionPayload: { characterId: resolved.characterId, stats, },
  },);
}, { capabilities: ["read-character",], },);

interface ResolvedStatCharacter {
  characterId: string | null;
  characterName: string;
}

/**
 * Resolve the character whose stats should be shown.
 * @param db
 * @param chatId
 * @param actorId
 * @returns void
 */
async function resolveStatCharacter(
  db: Kysely<DB>,
  chatId: string,
  actorId: string,
): Promise<ResolvedStatCharacter> {
  // 1. Impersonated character takes precedence.
  const participant = await db
    .selectFrom("chat_participants",)
    .select(["impersonate_actor_id",],)
    .where("chat_id", "=", chatId,)
    .where("actor_id", "=", actorId,)
    .executeTakeFirst();

  if (participant?.impersonate_actor_id) {
    const actor = await db
      .selectFrom("actors",)
      .select(["display_name",],)
      .where("id", "=", participant.impersonate_actor_id,)
      .executeTakeFirst();

    return {
      characterId: participant.impersonate_actor_id,
      characterName: actor?.display_name ?? "this character",
    };
  }

  // 2. First non-user participant (the character being talked to).
  const character = await db
    .selectFrom("chat_participants",)
    .innerJoin("actors", "actors.id", "chat_participants.actor_id",)
    .where("chat_participants.chat_id", "=", chatId,)
    .where("chat_participants.actor_id", "!=", actorId,)
    .select(["actors.id", "actors.display_name",],)
    .executeTakeFirst();

  return {
    characterId: character?.id ?? null,
    characterName: character?.display_name ?? "this character",
  };
}

interface StatRow {
  level: number;
  hp: number;
  maxHp: number;
  mp: number;
  maxMp: number;
  ac: number;
  str: number;
  dex: number;
  con: number;
  int: number;
  wis: number;
  cha: number;
  xp: number;
  xpToNext: number;
}

/** The stats report: the catalog template plus the character's name and numbers. */
export function statsReport(name: string, s: StatRow,): SystemMessageDescriptor {
  return msg("assistant.stats.report", { name, ...statValues(s,), },);
}

/** The stats row's numbers, as the report template's interpolation params. */
function statValues(s: StatRow,): Record<string, number> {
  return {
    level: s.level,
    hp: s.hp,
    maxHp: s.maxHp,
    mp: s.mp,
    maxMp: s.maxMp,
    ac: s.ac,
    str: s.str,
    dex: s.dex,
    con: s.con,
    int: s.int,
    wis: s.wis,
    cha: s.cha,
    xp: s.xp,
    xpToNext: s.xpToNext,
  };
}
