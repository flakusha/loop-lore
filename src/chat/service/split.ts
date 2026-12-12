// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Party Split / Reunion (C7 Phase 3 — group-chat VN party migration)
 *
 * Party split: creates N branched chats directly, each with a different subset
 * of participants. A narration message is injected into each branch and the
 * parent chat.
 *
 * Party reunion: merges messages from a source chat into the primary chat
 * in chronological order, deduplicates participants, and archives the source.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { getLogger, } from "../../logger";
import { emitPluginEvent, } from "../../plugins/event-bus";
import { registry, } from "../../plugins/registry";
import { recordCarriage, } from "./carriage";
import { archiveChat, } from "./crud/archive";
import { isChatOwner, } from "./owners-core";
import { copyMessagesToPrimary, createBranchChat, mergeParticipantsIntoPrimary, } from "./split-utils";
import { validateBranchSpecs, } from "./split-validate";
import { injectNarration, } from "./transitions";
import type { ServiceError, } from "./types";

// ── Types ──────────────────────────────────────────────────────────────────

/** One branch in a party split. */
export interface SplitBranch {
  locationId: string;
  actorIds: string[];
  name?: string;
}

/** Parameters for party split. */
export interface SplitPartyParams {
  chatId: string;
  actorId: string;
  branches: SplitBranch[];
}

/** Successful split result. */
export interface SplitSuccess {
  ok: true;
  branches: { chatId: string; locationId: string; participantCount: number }[];
  splitNarration: string;
}

/** Result type for party split. */
export type SplitPartyResult = SplitSuccess | ServiceError;

/** Parameters for party reunion. */
export interface ReunitePartyParams {
  primaryChatId: string;
  secondaryChatId: string;
  actorId: string;
}

/** Successful reunion result. */
export interface ReuniteSuccess {
  ok: true;
  mergedMessageCount: number;
  reunionNarration: string;
}

/** Result type for party reunion. */
export type ReunitePartyResult = ReuniteSuccess | ServiceError;

// ── Party Split ────────────────────────────────────────────────────────────

/**
 * Split a party into N sub-parties at different locations.
 *
 * Each branch creates a new chat with `parent_chat_id = sourceChatId`, copying
 * the source chat's type, mode, and GM config. Participants not in a branch's
 * actor list are excluded. The source chat receives a "party split" narration;
 * each branch receives a "party splits — [name]" narration.
 *
 * Ownership guard: only the chat owner may split.
 * @param database
 * @param params
 * @returns void
 */
export async function splitParty(
  database: Kysely<DB>,
  params: SplitPartyParams,
): Promise<SplitPartyResult> {
  const { chatId, actorId, branches, } = params;

  const chat = await database
    .selectFrom("chats",)
    .select(["id", "name", "created_by", "type", "mode", "gm_config", "world_id", "encryption_level",],)
    .where("id", "=", chatId,)
    .executeTakeFirst();

  if (!chat) {
    return { code: "not_found", message: "Chat not found", };
  }

  if (!(await isChatOwner(database, chatId, actorId,))) {
    return { code: "forbidden", message: "Only the chat owner can split the party", };
  }

  if (branches.length < 2) {
    return { code: "bad_request", message: "At least two branches are required", };
  }

  // Branch specs are caller-authored (REST route or /split command) —
  // validate locations/actors BEFORE any write so bad specs get a
  // ServiceError instead of raw FK errors or silent participant skips.
  const validation = await validateBranchSpecs(database, { worldId: chat.world_id, branches, chatId, },);
  if ("code" in validation) { return validation; }

  const allNames: string[] = Array.from(branches, b => b.name ?? "Unknown",);

  // One transaction: a failure at branch k must not leave branches 1..k-1
  // committed with no narration and no carriage record.
  const branchResults = await database.transaction().execute(async (trx,) => {
    const results: { chatId: string; locationId: string; participantCount: number }[] = [];
    for (const branch of branches) {
      results.push(
        await createBranchChat(
          trx,
          chatId,
          {
            type: chat.type,
            mode: chat.mode,
            gm_config: chat.gm_config,
            world_id: chat.world_id,
            encryption_level: chat.encryption_level,
          },
          branch.name ?? "Unknown",
          branch.locationId,
          branch.actorIds,
          actorId,
        ),
      );
    }

    await injectNarration(
      trx,
      chatId,
      `The party splits into separate groups: ${allNames.join(", ",)}.`,
    );

    return results;
  },);

  // Carriage record: party-scope evidence attached to the initiating
  // chat; branch destinations live in the payload. Best-effort — never
  // fail a completed split.
  try {
    await recordCarriage(database, {
      chatId,
      scope: "party",
      payload: { branches: branchResults, },
    },);
  } catch (error: unknown) {
    getLogger()
      .child({ module: "chat.split", },)
      .warn("carriage record failed", { chatId, error: String(error,), },);
  }

  // Fan the split result out to registered plugin event handlers
  // (`chat.party_split`), mirroring `chat.created` — per-handler errors
  // are isolated by the EventBus dispatcher.
  await emitPluginEvent(
    registry.getAllEventHandlers(),
    "chat.party_split",
    { chatId, actorId, branches: branchResults, },
  );

  return {
    ok: true,
    branches: branchResults,
    splitNarration: `The party splits into: ${allNames.join(", ",)}.`,
  };
}

// ── Party Reunion ──────────────────────────────────────────────────────────

/**
 * Reunite split parties: merge messages from the secondary chat into the
 * primary chat in chronological order, deduplicate participants, and post
 * a reunion narration in both chats.
 *
 * Ownership guard: only the primary chat owner may initiate reunion.
 * @param database
 * @param params
 * @returns void
 */
export async function reuniteChats(
  database: Kysely<DB>,
  params: ReunitePartyParams,
): Promise<ReunitePartyResult> {
  const { primaryChatId, secondaryChatId, actorId, } = params;

  const primary = await database
    .selectFrom("chats",)
    .select(["id", "created_by",],)
    .where("id", "=", primaryChatId,)
    .executeTakeFirst();

  const secondary = await database
    .selectFrom("chats",)
    .select(["id", "created_by",],)
    .where("id", "=", secondaryChatId,)
    .executeTakeFirst();

  if (!primary) { return { code: "not_found", message: "Primary chat not found", }; }
  if (!secondary) { return { code: "not_found", message: "Secondary chat not found", }; }

  if (!(await isChatOwner(database, primaryChatId, actorId,))) {
    return { code: "forbidden", message: "Only the primary chat owner can initiate a reunion", };
  }

  if (!(await isChatOwner(database, secondaryChatId, actorId,))) {
    return { code: "forbidden", message: "Only the secondary chat owner can initiate a reunion", };
  }

  // One transaction for the merge: a failure after the copy must not leave
  // a half-merged primary next to an active secondary.
  const mergedCount = await database.transaction().execute(async (trx,) => {
    const count = await copyMessagesToPrimary(trx, primaryChatId, secondaryChatId,);
    await mergeParticipantsIntoPrimary(trx, primaryChatId, secondaryChatId,);
    await injectNarration(
      trx,
      primaryChatId,
      "The party reunites! The separate groups come back together.",
    );

    return count;
  },);

  // BUG-reunite-narrates-archived: make the narration true — archive the
  // secondary so it leaves the active list and stops accepting messages.
  // Role is undefined (not the route's session role) because both chats'
  // ownership was already verified above; no admin bypass is needed. The
  // "archived" narration is posted only after the archive actually succeeds.
  const archived = await archiveChat(database, secondaryChatId, actorId, undefined,);
  if ("ok" in archived) {
    await injectNarration(
      database,
      secondaryChatId,
      "The party has reunited elsewhere. This branch is now archived.",
    );
  } else {
    getLogger().child({ module: "chat.split", },).warn("reunion archive failed", { chatId: secondaryChatId, },);
  }

  await emitPluginEvent(
    registry.getAllEventHandlers(),
    "chat.party_reunited",
    { primaryChatId, secondaryChatId, mergedMessageCount: mergedCount, },
  );

  return {
    ok: true,
    mergedMessageCount: mergedCount,
    reunionNarration: "The party reunites! The separate groups come back together.",
  };
}
// --- Narration detection (regex) ---

const SPLIT_PATTERNS: RegExp[] = [
  /\bwe\s+split\s+up\b/i,
  /\bsplit\s+up\b/i,
  /\bi'll\s+go\s+\w+,\s*you\s+go\s+\w+/i,
  /\bparty\s+splits\b/i,
];

const REUNITE_PATTERNS: RegExp[] = [
  /\bwe\s+meet\s+back\b/i,
  /\bgroup\s+reunites\b/i,
  /\bparty\s+reunites\b/i,
  /\breunite\b/i,
];

export function detectSplitIntent(text: string,): boolean {
  return SPLIT_PATTERNS.some((pattern,) => pattern.test(text,));
}

export function detectReuniteIntent(text: string,): boolean {
  return REUNITE_PATTERNS.some((pattern,) => pattern.test(text,));
}
