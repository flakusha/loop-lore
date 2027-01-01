// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /loc-list, /loc-get — assistant read access to locations in a world.
 *
 * Both commands gate on `requireWorldAccess`, the same guard
 * `src/routes/worlds/locations.ts` applies to its own handlers.
 *
 * `/loc-update` lives in `./locations-update`, which also owns the
 * `/loc-update` argument parser.
 */

import { requireWorldAccess, } from "../../routes/worlds/access";
import { safeJsonParse, } from "../../utils";
import { msg, sys, } from "./i18n/system-message";
import { parseLocationUpdates, } from "./locations-update";
import { type CommandResult, registerCommand, type SystemMessageParam, } from "./registry";

// `parseLocationUpdates` moved to `./locations-update`, the module that owns
// `/loc-update`. It is re-exported here so existing importers keep working,
// and the import keeps `/loc-update` registering before `/loc-list` and
// `/loc-get` — the order the frozen command vectors expect.
export { parseLocationUpdates, };

registerCommand("loc-list", async (args, ctx,): Promise<CommandResult> => {
  const worldId = args[0] ?? ctx.activeChat?.worldId;
  if (!worldId) {
    return sys("assistant.locations.listUsage",);
  }

  const db = ctx.db;
  if (!db) { return sys("assistant.locations.noDatabase",); }

  const denied = await requireWorldAccess(db, worldId, ctx.userId ?? null, ctx.userRole ?? null,);
  if (denied) {
    return sys("assistant.worlds.denied", { worldId, },);
  }

  const rows = await db
    .selectFrom("locations",)
    .select(["id", "name", "kind",],)
    .where("world_id", "=", worldId,)
    .orderBy("name", "asc",)
    .execute();

  if (rows.length === 0) {
    return sys("assistant.locations.none", { worldId, },);
  }

  const list = rows.map((l,) => msg("assistant.locations.row", { name: l.name, kind: l.kind, id: l.id, },));
  return sys("assistant.locations.list", { count: rows.length, lines: list, }, {
    action: "loc-list",
    actionPayload: { worldId, locations: rows, },
  },);
}, { requiredRole: "member", capabilities: ["read-world", "cross-user",], },);

registerCommand("loc-get", async (args, ctx,): Promise<CommandResult> => {
  const locId = args[0];
  if (!locId) {
    return sys("assistant.locations.getUsage",);
  }

  const db = ctx.db;
  if (!db) { return sys("assistant.locations.noDatabase",); }

  const loc = await db
    .selectFrom("locations",)
    .select([
      "id",
      "world_id",
      "name",
      "description",
      "kind",
      "mobility_mode",
      "parent_location_id",
      "coord_x",
      "coord_y",
      "coord_z",
      "connections",
    ],)
    .where("id", "=", locId,)
    .executeTakeFirst();

  // DO NOT "FIX" THE ORDERING BELOW. Authorization needs `world_id`, and
  // `world_id` lives on this row — there is no other place it is recorded, so a
  // location outside a world-scoped chat cannot be authorized without reading
  // the row first. Confidentiality is therefore carried by the response wording
  // rather than by check ordering: "missing" and "not yours" produce byte-
  // identical messages, so the id cannot be used as an existence oracle, and the
  // projection above never reaches the caller unless the check below passes.
  // Moving the guard earlier would need a world argument this command does not
  // take; deleting it would remove the only access control on the row.
  if (!loc) {
    return sys("assistant.locations.denied", { id: locId, },);
  }

  const denied = await requireWorldAccess(db, loc.world_id, ctx.userId ?? null, ctx.userRole ?? null,);
  if (denied) {
    return sys("assistant.locations.denied", { id: locId, },);
  }

  const parsed = safeJsonParse<unknown>(loc.connections,);
  const connIds = parsed.ok && Array.isArray(parsed.value,)
    ? parsed.value.filter((id,): id is string => typeof id === "string")
    : [];

  const connList: SystemMessageParam[] = connIds.length === 0
    ? ["_none_",]
    : connIds.map((id,) => msg("assistant.locations.connectionRow", { id, },));

  const coords = [loc.coord_x, loc.coord_y, loc.coord_z,];
  const coordLine = coords.every((c,) => c === null)
    ? []
    : [msg("assistant.locations.coordsLine", { coords: coords.map((c,) => c ?? 0).join(", ",), },),];

  return sys("assistant.locations.detail", {
    lines: [
      msg("assistant.locations.header", { name: loc.name, id: loc.id, },),
      msg("assistant.locations.worldLine", { world: loc.world_id, },),
      msg("assistant.locations.kindLine", { kind: loc.kind, mobility: loc.mobility_mode, },),
      ...(loc.parent_location_id ? [msg("assistant.locations.parentLine", { id: loc.parent_location_id, },),] : []),
      ...coordLine,
      ...(loc.description ? [msg("assistant.locations.descriptionLine", { description: loc.description, },),] : []),
      msg("assistant.locations.connectionsLine", { count: connIds.length, lines: connList, },),
    ],
  }, { action: "loc-get", actionPayload: { location: loc, connections: connIds, }, },);
}, { requiredRole: "member", capabilities: ["read-world", "cross-user",], },);
