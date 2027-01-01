// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /item-transfer, /item-drop, /item-pickup — assistant commands that move an
 * item instance between characters and locations.
 *
 * These commands do NOT mutate. Each guards and validates, then returns a
 * preview whose `actionPayload` carries everything the frontend confirm dialog
 * needs — including entity NAMES, never raw ids — and which the handler in
 * `src/frontend/alpine/chat-actions/item-actions.ts` turns into
 * POST /api/v1/worlds/:worldId/item-instances/:instanceId/transfer. That route
 * accepts `toLocationId` and/or `toActorId`, so:
 *   - transfer → explicit destination (location or character)
 *   - drop     → toLocationId = the chat's current location
 *   - pickup   → toActorId  = the chat's current character
 *
 * Item data is world-scoped and owner-scoped, so every command here runs
 * `checkWorldOwnership` from `src/routes/story-items/handlers.ts` before any
 * row is read.
 */

import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { checkWorldOwnership, } from "../../routes/story-items/handlers";
import { msg, sys, } from "./i18n/system-message";
import {
  type CommandContext,
  type CommandResult,
  registerCommand,
  type SystemMessageDescriptor,
} from "./registry";

/** Join preview paragraphs: the first as-is, each later one after a blank line. */
function paragraphs(lines: SystemMessageDescriptor[],): SystemMessageDescriptor {
  const [first = lines[0]!, ...rest] = lines;
  return msg("assistant.items.preview", {
    lines: [first, ...rest.map((line,) => msg("assistant.format.gapParagraph", { paragraph: line, },)),],
  },);
}

/**
 * One `world_items` row plus its definition name — the minimum the mutation
 * commands need to guard, name the item, and describe the real effect.
 */
interface InstanceRow {
  id: string;
  world_id: string;
  item_id: string;
  location_id: string | null;
  owner_actor_id: string | null;
  quantity: number;
  name: string;
}

/**
 * Resolve a `world_items` row (with the definition's display name) for a
 * mutation command. When the chat has a world the lookup is narrowed to it —
 * an instance belonging to some *other* world is then never even identified,
 * so "missing" and "not owned" stay indistinguishable. Outside a world-scoped
 * chat the row's own `world_id` is the only place it is recorded, so that is
 * the fallback. Mirrors the read-first ordering `/item-get` uses.
 */
async function resolveInstance(
  db: Kysely<DB>,
  instanceId: string,
  chatWorldId: string | undefined,
): Promise<InstanceRow | null> {
  const byId = db
    .selectFrom("world_items",)
    .innerJoin("items", "items.id", "world_items.item_id",)
    .select([
      "world_items.id",
      "world_items.world_id",
      "world_items.item_id",
      "world_items.location_id",
      "world_items.owner_actor_id",
      "world_items.quantity",
      "items.name",
    ],)
    .where("world_items.id", "=", instanceId,);

  const row = chatWorldId
    ? await byId.where("world_items.world_id", "=", chatWorldId,).executeTakeFirst()
    : await byId.executeTakeFirst();

  return row ?? null;
}

/**
 * Shared guard for the mutation commands: resolve the instance, then apply the
 * same `checkWorldOwnership` gate `handleTransfer`/`handleInstance` apply on
 * the HTTP routes. Missing and not-owned return byte-identical messages so the
 * instance id cannot be used as an existence oracle.
 */
async function guardInstance(
  ctx: CommandContext,
  instanceId: string,
): Promise<{ db: Kysely<DB>; instance: InstanceRow } | { error: SystemMessageDescriptor }> {
  const db = ctx.db;
  if (!db) {
    return { error: msg("assistant.items.noDatabase",), };
  }

  const instance = await resolveInstance(db, instanceId, ctx.activeChat?.worldId,);
  const denied = msg("assistant.items.instanceDenied", { instanceId, },);
  if (!instance) { return { error: denied, }; }

  const owned = await checkWorldOwnership(db, instance.world_id, ctx.userId ?? null, ctx.userRole ?? null,);
  if (!owned) { return { error: denied, }; }

  return { db, instance, };
}

/** How the transfer route names its destination, for preview text. */
function destinationLabel(
  payload: { toLocationId?: string; toActorId?: string; toName: string },
): SystemMessageDescriptor {
  return payload.toActorId
    ? msg("assistant.items.destinationCharacter", { name: payload.toName, id: payload.toActorId, },)
    : msg("assistant.items.destinationLocation", { name: payload.toName, id: payload.toLocationId ?? "", },);
}

registerCommand("item-transfer", async (args, ctx,): Promise<CommandResult> => {
  const [instanceId, to,] = args;
  if (!instanceId || !to) {
    return sys("assistant.items.transferUsage",);
  }

  const guarded = await guardInstance(ctx, instanceId,);
  if ("error" in guarded) {
    return sys(guarded.error,);
  }

  const { db, instance, } = guarded;

  // Resolve the destination: a location in the instance's world first, then a
  // character. The transfer route itself only validates locations against the
  // world, so the command narrows it here rather than letting the confirm
  // dialog fire for a destination that would 404.
  const loc = await db
    .selectFrom("locations",)
    .select(["id", "name",],)
    .where("id", "=", to,)
    .where("world_id", "=", instance.world_id,)
    .executeTakeFirst();

  const actor = loc ? null : await db
    .selectFrom("actors",)
    .select(["id", "display_name",],)
    .where("id", "=", to,)
    // World-narrowed like the location branch: an actor outside the instance's
    // world would make the item invisible to every inventory surface.
    .where((eb,) =>
      eb.exists(
        eb.selectFrom("world_members",)
          .select("actor_id",)
          .whereRef("world_members.actor_id", "=", "actors.id",)
          .where("world_members.world_id", "=", instance.world_id,),
      )
    )
    .executeTakeFirst();

  if (!loc && !actor) {
    return sys("assistant.items.transferRejected", { to, },);
  }

  const payload = {
    worldId: instance.world_id,
    instanceId,
    quantity: instance.quantity,
    ...(loc ? { toLocationId: loc.id, } : { toActorId: actor!.id, }),
    itemName: instance.name,
    toName: loc?.name ?? actor!.display_name,
  };

  return sys(
    paragraphs([
      msg("assistant.items.transferPreview", {
        name: instance.name,
        id: instanceId,
        quantity: instance.quantity,
        to: destinationLabel(payload,),
      },),
      msg("assistant.items.transferNote",),
      msg("assistant.items.confirmNote",),
    ],),
    { action: "item-transfer", actionPayload: payload, },
  );
}, { requiredRole: "member", capabilities: ["write-world", "cross-user",], },);

registerCommand("item-drop", async (args, ctx,): Promise<CommandResult> => {
  const instanceId = args[0];
  if (!instanceId) {
    return sys("assistant.items.dropUsage",);
  }

  const guarded = await guardInstance(ctx, instanceId,);
  if ("error" in guarded) {
    return sys(guarded.error,);
  }

  const { db, instance, } = guarded;
  if (!instance.owner_actor_id) {
    return sys("assistant.items.dropRejected", { name: instance.name, id: instanceId, },);
  }

  // "Drop at the current location" means the chat's scene location — the same
  // `chats.current_location_id` the travel and GM systems treat as "here".
  const chat = await db
    .selectFrom("chats",)
    .select("current_location_id",)
    .where("id", "=", ctx.chatId,)
    .executeTakeFirst();

  if (!chat?.current_location_id) {
    return sys("assistant.items.dropNoLocation",);
  }

  const loc = await db
    .selectFrom("locations",)
    .select("name",)
    .where("id", "=", chat.current_location_id,)
    .executeTakeFirst();

  const payload = {
    worldId: instance.world_id,
    instanceId,
    quantity: instance.quantity,
    toLocationId: chat.current_location_id,
    itemName: instance.name,
    toName: loc?.name ?? chat.current_location_id,
  };

  return sys(
    paragraphs([
      msg("assistant.items.dropPreview", {
        name: instance.name,
        id: instanceId,
        quantity: instance.quantity,
        location: payload.toName,
        locationId: chat.current_location_id,
      },),
      msg("assistant.items.dropNote",),
      msg("assistant.items.confirmNote",),
    ],),
    { action: "item-drop", actionPayload: payload, },
  );
}, { requiredRole: "member", capabilities: ["write-world", "cross-user",], },);

registerCommand("item-pickup", async (args, ctx,): Promise<CommandResult> => {
  const instanceId = args[0];
  const toActorId = args[1] ?? ctx.currentCharacter?.id;
  if (!instanceId || !toActorId) {
    return sys("assistant.items.pickupUsage",);
  }

  const guarded = await guardInstance(ctx, instanceId,);
  if ("error" in guarded) {
    return sys(guarded.error,);
  }

  const { db, instance, } = guarded;
  if (!instance.location_id || instance.owner_actor_id) {
    return sys("assistant.items.pickupRejected", { name: instance.name, id: instanceId, },);
  }

  const receiver = await db
    .selectFrom("actors",)
    .select("display_name",)
    .where("id", "=", toActorId,)
    // Same world-membership narrowing as /item-transfer: an actor outside the
    // instance's world could never see the item again after picking it up.
    .where((eb,) =>
      eb.exists(
        eb.selectFrom("world_members",)
          .select("actor_id",)
          .whereRef("world_members.actor_id", "=", "actors.id",)
          .where("world_members.world_id", "=", instance.world_id,),
      )
    )
    .executeTakeFirst();

  if (!receiver) {
    return sys("assistant.items.pickupNotCharacter", { id: toActorId, },);
  }

  const payload = {
    worldId: instance.world_id,
    instanceId,
    quantity: instance.quantity,
    toActorId,
    itemName: instance.name,
    toName: receiver.display_name,
  };

  return sys(
    paragraphs([
      msg("assistant.items.pickupPreview", {
        name: instance.name,
        id: instanceId,
        quantity: instance.quantity,
        receiver: receiver.display_name,
        receiverId: toActorId,
      },),
      msg("assistant.items.pickupNote",),
      msg("assistant.items.confirmNote",),
    ],),
    { action: "item-pickup", actionPayload: payload, },
  );
}, { requiredRole: "member", capabilities: ["write-world", "cross-user",], },);
