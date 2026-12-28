// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /world-list, /world-get — assistant read access to worlds.
 *
 * `/world-list` mirrors the visibility rule `handleListWorlds` already applies
 * in `src/routes/worlds/worlds.ts`: a world is visible when the caller owns it,
 * when it is public, or when the caller is a member of it. `/world-get` gates
 * the detail read through `requireWorldAccess`, the guard the world routes use.
 * The mutating side (`/world-update`, `/world-delete`) lives in
 * `./worlds-mutate` and composes with `requireWorldOwner`.
 */

import { WorldVisibility, } from "../../db/enums";
import { requireWorldAccess, } from "../../routes/worlds/access";
import { msg, sys, } from "./i18n/system-message";
import { type CommandResult, registerCommand, type SystemMessageParam, } from "./registry";

registerCommand("world-list", async (_args, ctx,): Promise<CommandResult> => {
  const db = ctx.db;
  if (!db) { return sys("assistant.worlds.noDatabase",); }

  const userId = ctx.userId ?? null;
  const base = db
    .selectFrom("worlds",)
    .select(["id", "name", "kind", "visibility", "owner_id",],);

  // An unauthenticated caller sees public worlds only — `owner_id = NULL` would
  // never match in SQL, so the membership branch needs a real user id.
  const rows = userId
    ? await base
      .where((eb,) =>
        eb.or([
          eb("owner_id", "=", userId,),
          eb("visibility", "=", WorldVisibility.Public,),
          eb.exists(
            eb.selectFrom("world_members",)
              .select("world_id",)
              .whereRef("world_members.world_id", "=", "worlds.id",)
              .where("world_members.actor_id", "=", userId,),
          ),
        ],)
      )
      .orderBy("name", "asc",)
      .execute()
    : await base
      .where("visibility", "=", WorldVisibility.Public,)
      .orderBy("name", "asc",)
      .execute();

  if (rows.length === 0) {
    return sys("assistant.worlds.none",);
  }

  const list = rows.map((w,) =>
    msg("assistant.worlds.row", {
      name: w.name,
      kind: w.kind,
      visibility: w.visibility,
      tag: w.owner_id === userId ? msg("assistant.worlds.yoursTag",) : "",
      id: w.id,
    },)
  );

  return sys("assistant.worlds.list", { count: rows.length, lines: list, }, {
    action: "world-list",
    actionPayload: { worlds: rows, },
  },);
}, { requiredRole: "member", capabilities: ["read-world", "cross-user",], },);

registerCommand("world-get", async (args, ctx,): Promise<CommandResult> => {
  const worldId = args[0];
  if (!worldId) {
    return sys("assistant.worlds.getUsage",);
  }

  const db = ctx.db;
  if (!db) { return sys("assistant.worlds.noDatabase",); }

  const denied = await requireWorldAccess(db, worldId, ctx.userId ?? null, ctx.userRole ?? null,);
  if (denied) {
    return sys("assistant.worlds.denied", { worldId, },);
  }

  const world = await db.selectFrom("worlds",).selectAll().where("id", "=", worldId,).executeTakeFirst();
  if (!world) {
    return sys("assistant.worlds.denied", { worldId, },);
  }

  const locations = await db
    .selectFrom("locations",)
    .select(["id", "name", "kind",],)
    .where("world_id", "=", worldId,)
    .orderBy("name", "asc",)
    .execute();

  const lore = await db
    .selectFrom("world_lore_entries",)
    .select(["id", "name",],)
    .where("world_id", "=", worldId,)
    .orderBy("name", "asc",)
    .execute();

  const locList: SystemMessageParam[] = locations.length === 0
    ? ["_none_",]
    : locations.map((l,) => msg("assistant.worlds.locationRow", { name: l.name, kind: l.kind, id: l.id, },));

  const loreList: SystemMessageParam[] = lore.length === 0
    ? ["_none_",]
    : lore.map((l,) => msg("assistant.worlds.loreRow", { name: l.name ?? "(untitled)", id: l.id, },));

  return sys("assistant.worlds.detail", {
    lines: [
      msg("assistant.worlds.header", { name: world.name, id: world.id, },),
      msg("assistant.worlds.kindLine", {
        kind: world.kind,
        visibility: world.visibility,
        difficulty: world.difficulty_modifier,
      },),
      ...(world.description ? [msg("assistant.worlds.descriptionLine", { description: world.description, },),] : []),
      ...(world.lore
        ? [
          msg("assistant.worlds.loreLine", {
            lore: world.lore.slice(0, 500,) + (world.lore.length > 500 ? "…" : ""),
          },),
        ]
        : []),
      msg("assistant.worlds.locationsLine", { count: locations.length, lines: locList, },),
      msg("assistant.worlds.loreEntriesLine", { count: lore.length, lines: loreList, },),
    ],
  }, { action: "world-get", actionPayload: { world, locations, lore, }, },);
}, { requiredRole: "member", capabilities: ["read-world", "read-lore", "cross-user",], },);
