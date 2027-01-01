// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Turn send gate — one authoritative verdict for the send pipeline.
 *
 * The pure {@link evaluateTurnSendGate} keeps the three blocking states in a
 * discriminated union so every caller emits the same machine-readable 409
 * reason. The async wrapper is the only DB-touching part and is called from
 * `send-intake.ts`, beside the other pre-insert gates.
 */
import { type Kysely, sql, } from "kysely";
import { ChatType, TurnStrategy, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { checkPaused, } from "../../group-chat/turn-selector";
import { getLogger, } from "../../logger";
import { safeJsonParse, } from "../../utils";
import { conflictResponse, internalErrorResponse, } from "../http-utils";

/** Machine-readable reasons a free message send can be refused. */
export type TurnSendBlockReason =
  | "pending_choice"
  | "pending_question"
  | "chat_paused"
  | "not_your_turn";

/** A blocking VN row, including the scene its card renders on. */
export interface PendingTurnDecision {
  kind: "choice" | "question";
  id: string;
  sceneIndex: number;
}

/** Pure verdict: allow, or one blocking reason with a client-safe payload. */
export type TurnSendVerdict =
  | { status: "allow" }
  | {
    status: "block";
    reason: TurnSendBlockReason;
    message: string;
    data: Record<string, unknown>;
  };

/** Everything the pure verdict needs; no DB handles, no I/O. */
export interface TurnSendGateInputs {
  chatType: string | null;
  storyState: string | null;
  turnStrategy: string | null;
  /** Sending actor after participant impersonation is resolved. */
  sendingActorId: string;
  /** Actor of the most recent visible message, when one exists. */
  currentSpeakerId: string | null;
  /** Eligible speakers in the chat (participant actor ids). */
  eligibleActorIds: string[];
  pendingDecision: PendingTurnDecision | null;
}

const BLOCKING_STRATEGIES: ReadonlySet<string> = new Set<string>([
  TurnStrategy.RoundRobin,
  TurnStrategy.SceneBased,
],);

/** @param decision */
function decisionMessage(decision: PendingTurnDecision,): string {
  return `Resolve the pending VN ${decision.kind} before sending a message. Skip it from the card to continue.`;
}

/**
 * Decide whether a free send is allowed. Order is load-bearing: an unresolved
 * decision comes first (its 409 names the scene so the client can navigate to
 * the Skip card), then pause, then strict turn order.
 * @param inputs
 * @returns the allow verdict or one blocking verdict
 */
export function evaluateTurnSendGate(inputs: TurnSendGateInputs,): TurnSendVerdict {
  if (inputs.pendingDecision) {
    const decision = inputs.pendingDecision;
    const reason = decision.kind === "choice" ? "pending_choice" : "pending_question";
    return {
      status: "block",
      reason,
      message: decisionMessage(decision,),
      data: {
        reason,
        kind: decision.kind,
        decisionId: decision.id,
        sceneIndex: decision.sceneIndex,
      },
    };
  }

  if (checkPaused(inputs.storyState,)) {
    return {
      status: "block",
      reason: "chat_paused",
      message: "This chat is paused. Resume it before sending a message.",
      data: { reason: "chat_paused", },
    };
  }

  // Direct chats and freeform group strategies do not enforce strict order.
  // An actor outside the participant set (or a chat with no computed order)
  // has no turn claim to violate, so those sends stay permitted.
  if (
    inputs.chatType === ChatType.Group &&
    inputs.turnStrategy !== null &&
    BLOCKING_STRATEGIES.has(inputs.turnStrategy,) &&
    inputs.eligibleActorIds.length > 0 &&
    inputs.currentSpeakerId !== null &&
    inputs.eligibleActorIds.includes(inputs.sendingActorId,) &&
    inputs.currentSpeakerId !== inputs.sendingActorId
  ) {
    return {
      status: "block",
      reason: "not_your_turn",
      message: "It's not your turn — wait for the current speaker.",
      data: { reason: "not_your_turn", currentSpeakerId: inputs.currentSpeakerId, },
    };
  }

  return { status: "allow", };
}

/**
 * Authoritative gate for the shared send pipeline. Malformed `gm_config`
 * fails closed (500), preserving the pre-existing VN gate contract.
 * @param database
 * @param chatId
 * @param actorId session user; impersonation is resolved from participants
 * @returns a 409/500 Response when blocked, null when the send may proceed
 */
export async function enforceTurnSendGate(
  database: Kysely<DB>,
  chatId: string,
  actorId: string,
): Promise<Response | null> {
  const chat = await database
    .selectFrom("chats",)
    .select(["gm_config", "story_state", "turn_strategy", "type",],)
    .where("id", "=", chatId,)
    .executeTakeFirst();

  if (!chat) { return null; }

  const parsed = chat.gm_config ? safeJsonParse<{ vnChoicesEnabled?: boolean }>(chat.gm_config,) : null;
  if (parsed && !parsed.ok) {
    getLogger().child({ module: "messages/create", },).error(
      "Turn send gate: malformed gm_config, refusing to guess the opt-in",
      new Error("Malformed gm_config JSON",),
      { chatId, actorId, },
    );

    return internalErrorResponse("Cannot evaluate VN settings for this chat",);
  }

  let pendingDecision: PendingTurnDecision | null = null;
  if (parsed?.ok && parsed.value.vnChoicesEnabled) {
    const pendingChoice = await database
      .selectFrom("vn_choices",)
      .select(["id", "scene_index",],)
      .where("chat_id", "=", chatId,)
      .where("status", "=", "available",)
      .limit(1,)
      .executeTakeFirst();

    if (pendingChoice) {
      pendingDecision = {
        kind: "choice",
        id: pendingChoice.id,
        sceneIndex: pendingChoice.scene_index,
      };
    } else {
      const pendingQuestion = await database
        .selectFrom("vn_questions",)
        .select(["id", "scene_index",],)
        .where("chat_id", "=", chatId,)
        .where("status", "=", "available",)
        .limit(1,)
        .executeTakeFirst();

      if (pendingQuestion) {
        pendingDecision = {
          kind: "question",
          id: pendingQuestion.id,
          sceneIndex: pendingQuestion.scene_index,
        };
      }
    }
  }

  let currentSpeakerId: string | null = null;
  let eligibleActorIds: string[] = [];
  let sendingActorId = actorId;
  if (!pendingDecision && chat.type === ChatType.Group) {
    const participants = await database
      .selectFrom("chat_participants",)
      .select(["actor_id", "impersonate_actor_id",],)
      .where("chat_id", "=", chatId,)
      .execute();

    const participantById = new Map(participants.map((p,) => [p.actor_id, p,]),);
    eligibleActorIds = Array.from(participants, (p,) => p.actor_id,);
    sendingActorId = participantById.get(actorId,)?.impersonate_actor_id ?? actorId;

    const lastMessage = await database
      .selectFrom("messages",)
      .select("actor_id",)
      .where("chat_id", "=", chatId,)
      .where("visibility", "=", "visible",)
      .orderBy("created_at", "desc",)
      .orderBy(sql`rowid`, "desc",)
      .limit(1,)
      .executeTakeFirst();

    // Messages store the real sender in actor_id, so map through the
    // participant's impersonation to compare speaking identities.
    const rawSpeakerId = lastMessage?.actor_id ?? null;
    const speakerParticipant = rawSpeakerId ? participantById.get(rawSpeakerId,) : undefined;
    currentSpeakerId = speakerParticipant?.impersonate_actor_id ?? rawSpeakerId;
  }

  const verdict = evaluateTurnSendGate({
    chatType: chat.type,
    storyState: chat.story_state,
    turnStrategy: chat.turn_strategy,
    sendingActorId,
    currentSpeakerId,
    eligibleActorIds,
    pendingDecision,
  },);

  if (verdict.status === "allow") { return null; }

  getLogger().child({ module: "messages/create", },).info(
    "Message rejected by the turn send gate",
    { chatId, actorId, reason: verdict.reason, },
  );

  return conflictResponse(verdict.message, verdict.data,);
}
