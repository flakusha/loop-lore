// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /split — branch the party chat into per-group child chats (C7).
 *
 *   /split <locationId>:<actorId>[,actorId...] [<locationId>:<actors> ...]
 *
 *   /split forest:alice,bob cave:gm          — two branches
 *
 * Each whitespace token is one branch group (the command parser splits on
 * whitespace, so the grammar carries no arrows or quotes). The grammar
 * needs at least two groups; `splitParty` validates that every location
 * belongs to the chat's world and every actor is a chat participant.
 *
 * Ownership: the service's `created_by === actorId` guard applies, with the
 * session user (`ctx.userId`) as the actor — never a client-supplied id.
 */
import { type SplitBranch, splitParty, } from "../../chat/service/split";
import { ChatParticipantRole, } from "../../db/enums";
import { msg, sys, } from "./i18n/system-message";
import { type CommandResult, registerCommand, type SystemMessageParam, } from "./registry";

registerCommand("split", async (args, ctx,): Promise<CommandResult> => {
  const db = ctx.db;
  if (!db) {
    return sys("assistant.split.noDatabase",);
  }

  const userId = ctx.userId;
  if (!userId) {
    return sys("assistant.split.noUser",);
  }

  const parsed = parseBranchGroups(args,);
  if (!parsed.ok) {
    return sys("assistant.split.invalid", { reason: parsed.reason, },);
  }

  const result = await splitParty(db, { chatId: ctx.chatId, actorId: userId, branches: parsed.branches, },);
  if ("code" in result) {
    return sys("assistant.split.failed", { error: result.message, },);
  }

  return sys("assistant.split.done", {
    count: result.branches.length,
    branches: result.branches.map((branch,) =>
      msg(
        branch.participantCount === 1 ? "assistant.split.branchOne" : "assistant.split.branchMany",
        { location: branch.locationId, chat: branch.chatId, count: branch.participantCount, },
      )
    ),
  }, { action: "party-split", actionPayload: { branches: result.branches, }, },);
}, { requiredRole: ChatParticipantRole.Owner, capabilities: ["write-chat",], },);

/** Parse `/split` branch-group tokens into service branches. */
function parseBranchGroups(
  args: string[],
): { ok: true; branches: SplitBranch[] } | { ok: false; reason: SystemMessageParam } {
  if (args.length < 2) {
    return { ok: false, reason: msg("assistant.split.reasonTwoGroups",), };
  }

  const branches: SplitBranch[] = [];
  for (const arg of args) {
    const separator = arg.indexOf(":",);
    if (separator <= 0 || separator === arg.length - 1) {
      return { ok: false, reason: msg("assistant.split.reasonNotGroup", { arg, },), };
    }

    const locationId = arg.slice(0, separator,);
    const actorIds = arg.slice(separator + 1,).split(",",).filter(id => id.length > 0);
    if (actorIds.length === 0) {
      return { ok: false, reason: msg("assistant.split.reasonNoActors", { location: locationId, },), };
    }

    branches.push({ locationId, actorIds, name: locationId, },);
  }

  return { ok: true, branches, };
}
