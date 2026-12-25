// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared send-time gate for the VN generation routes (choices, questions,
 * story): chat access, age gate, participant presence, then NSFW consent —
 * in the same order as messages/send-intake.ts, before any generation or
 * persistence.
 */
import type { Kysely, } from "kysely";
import { checkChatAccess, } from "../../chat/service";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { forbidden, } from "../../validation/middleware";
import { jsonError, } from "../http-utils";
import {
  enforceAgeGate,
  enforceNsfwConsentForChatActors,
  listChatNonUserActorIds,
} from "../messages/guards";

/** Args for {@link guardVnGenerateChat}. */
export interface VnGenerateGuardArgs {
  database: Kysely<DB>;
  config: Config;
  chatId: string;
  userId: string;
  userRole: string | null;
}

/**
 * Run the VN-generation gates for one chat request.
 * @returns The refusal Response, or null when generation may proceed. A chat
 * with no character participants has nothing to generate against (the
 * assembler would throw), so it refuses with a 400.
 */
export async function guardVnGenerateChat({
  database,
  config,
  chatId,
  userId,
  userRole,
}: VnGenerateGuardArgs,): Promise<Response | null> {
  const access = await checkChatAccess(database, chatId, userId, userRole,);
  if (!access.ok) { return forbidden(); }

  const ageRejection = await enforceAgeGate(database, userId,);
  if (ageRejection) { return ageRejection; }

  const participantActorIds = await listChatNonUserActorIds(database, chatId, userId,);
  if (participantActorIds.length === 0) {
    return jsonError("Chat has no participants", 400,);
  }

  return enforceNsfwConsentForChatActors({
    database,
    config,
    userId,
    chatId,
    surface: "send",
  },);
}
