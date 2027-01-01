// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /char-list, /char-get — assistant access to the caller's own characters.
 *
 * Characters have no world scope: the authoritative guard is `actors.owner_id`.
 * The reads deliberately do NOT inherit the route's `admin.character` branch:
 * `ctx.userRole` now exists but is unused there, and ownership stays a WHERE
 * clause so another user's row is never fetched into this process. Narrower
 * than the route, on purpose. `/char-update` lives in `./characters-update`,
 * which also owns the `/char-update` argument parser.
 */

import { ActorType, } from "../../db/enums";
import { parseCharacterUpdates, } from "./characters-update";
import { msg, sys, } from "./i18n/system-message";
import { type CommandResult, registerCommand, type SystemMessageParam, } from "./registry";

// `parseCharacterUpdates` moved to `./characters-update`, the module that owns
// `/char-update`. It is re-exported here so existing importers keep working,
// and the import keeps `/char-update` registering before `/char-list` and
// `/char-get` — the order the frozen command vectors expect.
export { parseCharacterUpdates, };

const CARD_FIELDS = [
  "id",
  "display_name",
  "agent_type",
  "description",
  "personality",
  "appearance",
  "default_outfit",
  "scenario",
  "character_version",
] as const;

registerCommand("char-list", async (_args, ctx,): Promise<CommandResult> => {
  const db = ctx.db;
  if (!db) { return sys("assistant.characters.noDatabase",); }

  const userId = ctx.userId;
  if (!userId) { return sys("assistant.characters.noUser",); }

  const rows = await db
    .selectFrom("actors",)
    .select(["id", "display_name", "agent_type", "description",],)
    .where("owner_id", "=", userId,)
    .where("actor_type", "=", ActorType.Character,)
    .orderBy("display_name", "asc",)
    .execute();

  if (rows.length === 0) {
    return sys("assistant.characters.none",);
  }

  const list = rows.map((a,) =>
    msg("assistant.characters.row", {
      name: a.display_name,
      type: a.agent_type,
      excerpt: a.description ? msg("assistant.characters.excerpt", { description: a.description.slice(0, 80,), },) : "",
      id: a.id,
    },)
  );

  return sys("assistant.characters.list", { count: rows.length, lines: list, },);
}, { requiredRole: "member", capabilities: ["read-character",], },);

registerCommand("char-get", async (args, ctx,): Promise<CommandResult> => {
  const charId = args[0];
  if (!charId) {
    return sys("assistant.characters.getUsage",);
  }

  const db = ctx.db;
  if (!db) { return sys("assistant.characters.noDatabase",); }

  const userId = ctx.userId;
  if (!userId) { return sys("assistant.characters.noUser",); }

  // Ownership is a WHERE clause, not a post-fetch comparison: another user's
  // character is never fetched into this process at all, so there is no row to
  // leak even if a later branch were to get the wording wrong. `!card` alone
  // covers "missing", "not a character", and "not yours" alike.
  const card = await db
    .selectFrom("actors",)
    .select(CARD_FIELDS,)
    .where("id", "=", charId,)
    .where("actor_type", "=", ActorType.Character,)
    .where("owner_id", "=", userId,)
    .executeTakeFirst();

  if (!card) {
    return sys("assistant.characters.denied", { charId, },);
  }

  const stats = await db
    .selectFrom("character_stats",)
    .select(["level", "hp", "max_hp", "ac", "speed", "str", "dex", "con", "int", "wis", "cha",],)
    .where("actor_id", "=", charId,)
    .executeTakeFirst();

  const lore = await db
    .selectFrom("actor_lore_entries",)
    .select(["id", "name",],)
    .where("actor_id", "=", charId,)
    .orderBy("name", "asc",)
    .execute();

  const statStr: SystemMessageParam = stats
    ? msg("assistant.characters.statsSummary", {
      level: stats.level,
      hp: stats.hp,
      maxHp: stats.max_hp,
      ac: stats.ac,
      speed: stats.speed,
      str: stats.str,
      dex: stats.dex,
      con: stats.con,
      int: stats.int,
      wis: stats.wis,
      cha: stats.cha,
    },)
    : "_none_";

  const loreList: SystemMessageParam[] = lore.length === 0
    ? ["_none_",]
    : lore.map((l,) =>
      msg("assistant.characters.loreRow", {
        name: l.name ?? msg("assistant.characters.untitled",),
        id: l.id,
      },)
    );

  return sys("assistant.characters.card", {
    lines: [
      msg("assistant.characters.header", { name: card.display_name, id: charId, },),
      msg("assistant.characters.agentTypeLine", { type: card.agent_type, },),
      ...(card.character_version
        ? [msg("assistant.characters.versionLine", { version: card.character_version, },),]
        : []),
      ...(card.description ? [msg("assistant.characters.descriptionLine", { description: card.description, },),] : []),
      ...(card.personality ? [msg("assistant.characters.personalityLine", { personality: card.personality, },),] : []),
      ...(card.appearance ? [msg("assistant.characters.appearanceLine", { appearance: card.appearance, },),] : []),
      ...(card.default_outfit ? [msg("assistant.characters.outfitLine", { outfit: card.default_outfit, },),] : []),
      ...(card.scenario ? [msg("assistant.characters.scenarioLine", { scenario: card.scenario, },),] : []),
      msg("assistant.characters.statsLine", { stats: statStr, },),
      msg("assistant.characters.loreLine", { count: lore.length, lines: loreList, },),
    ],
  },);
}, { requiredRole: "member", capabilities: ["read-character", "read-lore",], },);
