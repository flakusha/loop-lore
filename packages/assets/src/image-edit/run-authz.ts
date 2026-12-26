// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import { checkChatAccess, } from "../../../../src/chat/service";
import { getDatabase, } from "../../../../src/db";
import type { DB, } from "../../../../src/db/schema";
import { forbiddenResponse, } from "../../../../src/routes/http-utils";
import type { createHonkboxEditProvider, honkboxProbeForImgEdit, } from "./provider-selection";
import type { ImageEditRequest, } from "./types";

export interface HandleRunAuth {
  database?: Kysely<DB>;
  userId?: string;
  userRole?: string | null;
  /**
   * Injectable honkbox resolvers (tests): the shared provider-selection
   * implementations by default. The seam exists so route tests never touch a
   * live honkbox endpoint and never depend on cross-file `mock.module` state,
   * which leaks across files in one bun process.
   */
  honkboxDeps?: {
    probeForImgEdit?: typeof honkboxProbeForImgEdit;
    createEditProvider?: typeof createHonkboxEditProvider;
  };
  /** Injectable config-file hydration (tests): the shared memoized loader by default. */
  loadFileTemplates?: () => Promise<void>;
}

/**
 * Authorization parity with `handleImageGeneration`: unauthenticated callers
 * get 401; chat/message linkage is scoped to chats the caller may access
 * (otherwise generated assets land on a foreign chat — IDOR write).
 * @param body
 * @param auth
 * @returns `null` when authorized, otherwise the 401/403 response.
 */
export async function authorizeRunLinkage(
  body: Pick<ImageEditRequest, "chatId" | "messageId">,
  auth: HandleRunAuth,
): Promise<Response | null> {
  const { database, userId, userRole, } = auth;
  if (!userId) {
    return Response.json({ error: "Authentication required", status: 401, }, { status: 401, },);
  }

  const db = database ?? getDatabase();
  if (body.chatId) {
    const access = await checkChatAccess(db, body.chatId, userId, userRole,);
    if (!access.ok) { return forbiddenResponse(); }
  }

  if (body.messageId) {
    const message = await db
      .selectFrom("messages",)
      .select("chat_id",)
      .where("id", "=", body.messageId,)
      .executeTakeFirst();

    if (!message) { return forbiddenResponse(); }
    // A pair naming two different chats would authorize the write on one
    // chat while pointing at another chat message.
    if (body.chatId && message.chat_id !== body.chatId) { return forbiddenResponse(); }
    const access = await checkChatAccess(db, message.chat_id, userId, userRole,);
    if (!access.ok) { return forbiddenResponse(); }
  }

  return null;
}
