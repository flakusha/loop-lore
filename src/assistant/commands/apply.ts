// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * `/apply` — direct field-level patches on an existing entity (epic batch
 * B4, `epic-assistant-entity-access.md`).
 *
 * Preview-only: the command parses the arguments, checks the SAME guard the
 * underlying HTTP route applies, and returns a preview action the frontend
 * confirms before calling the real route. Nothing is persisted here.
 *
 * Route called on confirm (frontend `apply-entity` handler in
 * `src/frontend/alpine/chat-actions/entities.ts`):
 * - PUT /api/v1/worlds/:worldId                    (world patch)
 * - PUT /api/v1/worlds/:worldId/locations/:locId   (location patch)
 * - PUT /api/v1/worlds/:worldId/items/:itemId      (item patch)
 * - PUT /api/v1/actors/:actorId                    (character patch)
 */
import { requireOwnedCharacter, requireOwnedWorldEntity, } from "./entity-guard";
import { formatPatch, parseEntityPatch, } from "./entity-patch";
import {
  CHARACTER_MODIFY_SPEC,
  ITEM_APPLY_SPEC,
  LOCATION_APPLY_SPEC,
  WORLD_APPLY_SPEC,
} from "./entity-patch-spec";
import { msg, sys, } from "./i18n/system-message";
import { type CommandResult, registerCommand, type SystemMessageDescriptor, } from "./registry";

const NO_DB = (what: string,): CommandResult => sys("assistant.apply.noDatabase", { what, },);

const APPLY_KINDS = ["world", "location", "item", "character",] as const;

// ── /apply <kind> <id> <patch> ───────────────────────────────

registerCommand("apply", async (args, ctx,): Promise<CommandResult> => {
  const kind = (args[0] || "") as (typeof APPLY_KINDS)[number];
  const entityId = args[1] || "";
  if (!kind || !entityId) {
    return sys("assistant.apply.usage",);
  }

  if (!APPLY_KINDS.includes(kind,)) {
    return sys("assistant.apply.unknownKind", { kind, kinds: APPLY_KINDS.join(", ",), },);
  }

  const db = ctx.db;
  if (!db) {
    return NO_DB(
      kind === "world" ? "Worlds" : kind === "location" ? "Locations" : kind === "item" ? "Items" : "Characters",
    );
  }

  const spec = kind === "world"
    ? WORLD_APPLY_SPEC
    : kind === "location"
    ? LOCATION_APPLY_SPEC
    : kind === "item"
    ? ITEM_APPLY_SPEC
    : CHARACTER_MODIFY_SPEC;

  const parsed = parseEntityPatch(args.slice(2,).join(" ",), spec, kind,);
  if (!parsed.ok) {
    return sys("assistant.apply.rejected", { error: parsed.error, },);
  }

  // The patch is parsed before any row is touched, but the guard runs before
  // the preview. For world the id IS the scope; for location/item `world_id`
  // lives on the row, so the row is read first — the same read-first ordering
  // `/loc-get` uses. Characters carry their own ownership guard
  // (`checkActorOwnership`) — the actor PUT route's own guard.
  let name: string;
  let worldId: string;
  let contentVersion: number | undefined;
  if (kind === "character") {
    const owned = await requireOwnedCharacter(db, entityId, ctx.userId ?? null, ctx.userRole ?? null,);
    if (!owned.ok) { return sys(owned.message,); }
    name = owned.character.name;
    worldId = "";
    // The actor PUT route requires the optimistic-locking version.
    contentVersion = owned.character.contentVersion;
  } else {
    const owned = await requireOwnedWorldEntity(db, kind, entityId, ctx.userId ?? null, ctx.userRole ?? null,);
    if (!owned.ok) { return sys(owned.message,); }
    name = owned.scope.name;
    worldId = owned.scope.worldId;
  }

  const changes = formatPatch(parsed.patch,);
  const effects: SystemMessageDescriptor[] = kind === "location"
    ? [
      ...(typeof parsed.patch.parentLocationId === "string"
        ? [msg("assistant.locUpdate.effectReparent", { id: parsed.patch.parentLocationId, },),]
        : []),
      ...(parsed.patch.connections !== undefined ? [msg("assistant.locUpdate.effectConnections",),] : []),
    ]
    : [];

  // Every PUT route behind these kinds bumps `updated_at` on the row it writes
  // (handleUpdateWorld/handleUpdateLocation, the item-definitions PUT, and the
  // actor PUT via updateWithVersionCheck). Surface it for every kind so the
  // preview names every row the confirm touches.
  effects.push(kind === "world" ? msg("assistant.apply.effectWorld",) : msg("assistant.apply.effectRow",),);

  return sys(
    msg("assistant.apply.preview", {
      name,
      id: entityId,
      changes,
      effects: effects.length > 0
        ? msg("assistant.apply.effects", {
          effects: effects.map((e,) => msg("assistant.apply.effectItem", { effect: e, },)),
        },)
        : "",
      confirm: msg("assistant.apply.confirm",),
    },),
    {
      action: "apply-entity",
      actionPayload: {
        kind,
        entityId,
        worldId,
        updates: parsed.patch,
        name,
        ...(contentVersion !== undefined ? { contentVersion, } : {}),
      },
    },
  );
}, { requiredRole: "member", capabilities: ["write-world", "write-character", "cross-user",], },);
