// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { t, } from "elysia";
import { getMessageWithAccess, } from "../../chat/service";
import { checkMergeAccess, } from "../../chat/service/merge/merge-service";
import { filterMessagesBySpoilerScope, } from "../../chat/spoiler-free";
import { MessageVariantQuery, } from "../../validation/schemas";
import { HttpStatus, jsonError, jsonResponse, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { isServiceError, serviceErrorToResponse, } from "./helpers";
import {
  isMessageInScope,
  requestSpoilerFree,
  resolveReadSpoilerScope,
  spoilerHiddenResponse,
} from "./read-handler-shared";
import type { ReadHandlerDeps, ReadRouteCtx, } from "./read-handler-shared";
import { resolveMessageContentForRender, } from "./render-message-content";

export async function getMessageVariantsHandler(deps: ReadHandlerDeps, ctx: ReadRouteCtx,): Promise<Response> {
  const { database, regexTransforms, } = deps;
  // Guest-open read (variants resolve through the same public branch).
  const auth = requestAuth(ctx,);
  const id = (ctx.params as { id: string }).id;

  const msgResult = await getMessageWithAccess(
    database,
    id,
    auth.userId,
    auth.userRole,
  );

  if (isServiceError(msgResult,)) { return serviceErrorToResponse(msgResult,); }
  const message = msgResult;
  const spoilerScope = await resolveReadSpoilerScope(
    database,
    message.chat_id as string,
    requestSpoilerFree(ctx.query,),
  );

  if (!isMessageInScope(spoilerScope, id,)) { return spoilerHiddenResponse(); }
  const parentId = message.parent_id as string | null;

  // BUG-get-messages-id-variants-toctou: re-authorize the parent's
  // CURRENT chat_id. Between the initial auth above and this lookup
  // the parent may have been moved to a chat the caller cannot read;
  // gating variants on the stale chat_id leaked the variant body.
  if (parentId) {
    const recheck = await getMessageWithAccess(
      database,
      parentId,
      auth.userId,
      auth.userRole,
    );

    if (isServiceError(recheck,)) {
      return serviceErrorToResponse(recheck,);
    }
  }

  if (!parentId) { return jsonResponse([],); }

  // Variants are identified by parent_id alone — they live alongside
  // their parent, so chat_id filtering is redundant once the parent
  // itself has been re-authorized above.
  const variants = filterMessagesBySpoilerScope(
    await database
      .selectFrom("messages",)
      .selectAll()
      .where("parent_id", "=", parentId,)
      // BUG-moderator-hidden-message: hidden siblings are not public.
      .where("visibility", "=", "visible",)
      .orderBy("swipe_index", "asc",)
      .orderBy("created_at", "asc",)
      .execute(),
    spoilerScope,
  );

  const variantPromises: Promise<Record<string, unknown>>[] = [];
  for (const v of variants) {
    variantPromises.push(
      (async (): Promise<Record<string, unknown>> => {
        try {
          // BUG-regex-transform-runs-at-store-time-not-render-time: render-time transforms.
          const c = await resolveMessageContentForRender(database, v, regexTransforms,);
          return { ...v, content: c, };
        } catch {
          return { ...v, content: "[Encrypted — unable to decrypt]", };
        }
      })(),
    );
  }

  const variantResults = await Promise.allSettled(variantPromises,);
  const enriched: Record<string, unknown>[] = [];
  for (const r of variantResults) {
    if (r.status === "fulfilled") { enriched.push(r.value,); }
  }

  return jsonResponse(enriched,);
}

export async function getMessageVariantHandler(deps: ReadHandlerDeps, ctx: ReadRouteCtx,): Promise<Response> {
  const { database, } = deps;
  // Guest-open read (single-variant select; same public branch).
  const auth = requestAuth(ctx,);
  const id = (ctx.params as { id: string }).id;
  const { variantIndex, } = ctx.query as typeof MessageVariantQuery.static;

  const msgResult = await getMessageWithAccess(
    database,
    id,
    auth.userId,
    auth.userRole,
  );

  if (isServiceError(msgResult,)) { return serviceErrorToResponse(msgResult,); }
  const message = msgResult;
  const spoilerScope = await resolveReadSpoilerScope(
    database,
    message.chat_id as string,
    requestSpoilerFree(ctx.query,),
  );

  if (!isMessageInScope(spoilerScope, id,)) { return spoilerHiddenResponse(); }
  const parentId = message.parent_id as string | null;

  // BUG-get-messages-id-variants-toctou: re-authorize the parent's
  // CURRENT chat_id (same guard as the /variants list endpoint above).
  if (parentId) {
    const recheck = await getMessageWithAccess(database, parentId, auth.userId, auth.userRole,);
    if (isServiceError(recheck,)) { return serviceErrorToResponse(recheck,); }
  }

  const variants = filterMessagesBySpoilerScope(
    await database
      .selectFrom("messages",)
      .selectAll()
      .where("parent_id", "=", message.parent_id as string,)
      .where("chat_id", "=", message.chat_id as string,)
      // BUG-moderator-hidden-message: hidden siblings are not selectable.
      .where("visibility", "=", "visible",)
      .orderBy("swipe_index", "asc",)
      .orderBy("created_at", "asc",)
      .execute(),
    spoilerScope,
  );

  const selected = variants[variantIndex];
  if (!selected) {
    return jsonError({
      message: auth.t?.("messages.invalidVariantIndex",) ?? "Invalid variant index",
      status: HttpStatus.BadRequest,
    },);
  }

  return jsonResponse(selected,);
}

export async function patchMessageVariantHandler(deps: ReadHandlerDeps, ctx: ReadRouteCtx,): Promise<Response> {
  const { database, } = deps;
  const auth = requestAuth(ctx,);
  const id = (ctx.params as { id: string }).id;
  const { variantIndex, } = ctx.body as typeof MessageVariantPatchBody.static;

  const msgResult = await getMessageWithAccess(
    database,
    id,
    auth.userId,
    auth.userRole,
  );

  if (isServiceError(msgResult,)) { return serviceErrorToResponse(msgResult,); }
  const message = msgResult;
  const parentId = message.parent_id as string | null;

  // Same TOCTOU re-auth as the GET selector: gate on the parent's
  // CURRENT chat, never a client-supplied chat id.
  let parentChatId = message.chat_id as string;
  if (parentId) {
    const recheck = await getMessageWithAccess(database, parentId, auth.userId, auth.userRole,);
    if (isServiceError(recheck,)) { return serviceErrorToResponse(recheck,); }
    parentChatId = recheck.chat_id as string;
  }

  const variants = await database
    .selectFrom("messages",)
    .selectAll()
    .where("parent_id", "=", message.parent_id as string,)
    .where("chat_id", "=", message.chat_id as string,)
    .where("visibility", "=", "visible",)
    .orderBy("swipe_index", "asc",)
    .orderBy("created_at", "asc",)
    .execute();

  const selected = variants[variantIndex];
  if (!selected || !parentId) {
    return jsonError({
      message: auth.t?.("messages.invalidVariantIndex",) ?? "Invalid variant index",
      status: HttpStatus.BadRequest,
    },);
  }

  // Shared-state write: `selected_swipe_index` persists on the parent row
  // for every reader, so read-level access is not enough — require
  // participant-level membership (the merge-write gate: creator/owner,
  // `chat_participants` member, or `admin.chat`). Denial keeps the
  // `not_found` shape above; anon (`userId` null) callers match no
  // membership row and are denied here too.
  const access = await checkMergeAccess(database, parentChatId, auth.userId ?? "", auth.userRole,);
  if (!access.ok) { return serviceErrorToResponse(access.error,); }

  await database
    .updateTable("messages",)
    .set({ selected_swipe_index: variantIndex, },)
    .where("id", "=", parentId,)
    .where("chat_id", "=", parentChatId,)
    .execute();

  return jsonResponse(selected,);
}

export const MessageVariantPatchBody = t.Object({ variantIndex: t.Integer({ minimum: 0, },), },);
