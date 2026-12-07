// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Ownership scoping for the `/dynamic/*` view fragments.
 *
 * Every loader under `routes/views/` takes a `ViewsViewer` so an unscoped read
 * cannot be written by accident: the auth derive leaves `ctx.userId` null for
 * anonymous callers rather than 401ing (`src/elysia-app.ts`), so each route
 * must narrow it itself before loading.
 */
import { type Expression, type ExpressionBuilder, type SqlBool, } from "kysely";
import type { DB, } from "../../db/schema";
import { can, } from "../../users/permissions";

/** Who is asking for a view fragment, resolved from the auth derive. */
export interface ViewsViewer {
  userId: string;
  userRole: string | null;
}

/**
 * Chats a viewer may see: the ones they created or participate in.
 *
 * Mirrors `checkChatAccess` (`src/chat/service/access.ts`). Chat creation
 * stores the creator's *user* id as the `owner` participant's `actor_id`
 * (`src/chat/service/crud/create.ts`), so `created_by` and the participant
 * `actor_id` share one id domain and both compare directly against `userId`.
 * @param viewer - who is asking
 * @returns a `where()` callback for a `chats` query
 */
export function visibleChatsTo(
  { userId, userRole, }: ViewsViewer,
): (eb: ExpressionBuilder<DB, "chats">,) => Expression<SqlBool> {
  if (can(userRole, "admin.chat",)) { return (eb,) => eb.val(true,); }

  return (eb,) =>
    eb.or([
      eb("chats.created_by", "=", userId,),
      eb.and([
        eb.exists(
          eb.selectFrom("chat_participants",)
            .select("chat_participants.chat_id",)
            .whereRef("chat_participants.chat_id", "=", "chats.id",)
            .where("chat_participants.actor_id", "=", userId,),
        ),
        eb.not(
          eb.exists(
            eb.selectFrom("moderation_actions",)
              .select("moderation_actions.id",)
              .where("moderation_actions.target_user_id", "=", userId,)
              .where("moderation_actions.deleted_at", "is", null,)
              .where("moderation_actions.action_type", "in", ["ban", "block",],)
              .where((mb,) =>
                mb.or([
                  mb("moderation_actions.scope", "=", "global",),
                  mb.and([
                    mb("moderation_actions.scope", "=", "chat",),
                    mb("moderation_actions.scope_id", "=", eb.ref("chats.id",),),
                  ],),
                ],)
              )
              .where((mb,) =>
                mb.or([
                  mb("moderation_actions.expires_at", "is", null,),
                  mb("moderation_actions.expires_at", ">", new Date().toISOString(),),
                ],)
              ),
          ),
        ),
      ],),
    ],);
}

/**
 * Characters a viewer may see: the `actors` rows they own.
 *
 * `admin.character` holders see every character — the same rule
 * `checkActorOwnership` (`src/routes/actor-auth.ts`) applies to the per-
 * character edit form, so the grid and the form cannot drift apart.
 * @param viewer - who is asking
 * @returns a `where()` callback for an `actors` query
 */
export function visibleCharactersTo(
  { userId, userRole, }: ViewsViewer,
): (eb: ExpressionBuilder<DB, "actors">,) => Expression<SqlBool> {
  if (can(userRole, "admin.character",)) { return (eb,) => eb.val(true,); }
  return (eb,) => eb("actors.owner_id", "=", userId,);
}

/**
 * Worlds a viewer may see in the `/dynamic/*` list/search fragments.
 *
 * The auth derive leaves `userId` null for anonymous callers instead of
 * 401ing, so a truthy-`userId` guard would leave the query unfiltered and
 * leak the whole table (private worlds included). Every arm filters:
 * `admin.world` sees all; authenticated non-admins see only their own rows
 * (the views layer stays stricter than GET /api/worlds, which also lists
 * public and member worlds); the guest tier (null id with `world.view`)
 * sees public worlds only; no identity at all matches nothing.
 * @param viewer - who is asking (`userId` null for anonymous callers)
 * @returns a `where()` callback for a `worlds` query
 */
export function visibleWorldsTo(
  { userId, userRole, }: { userId: string | null; userRole: string | null },
): (eb: ExpressionBuilder<DB, "worlds">,) => Expression<SqlBool> {
  if (can(userRole, "admin.world",)) { return (eb,) => eb.val(true,); }
  if (userId) { return (eb,) => eb("worlds.owner_id", "=", userId,); }
  if (can(userRole, "world.view",)) { return (eb,) => eb("worlds.visibility", "=", "public",); }
  return (eb,) => eb.val(false,);
}
