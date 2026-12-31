// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 300

/**
 * Shared guard helpers for the message-create route.
 */

import type { Kysely, } from "kysely";
import { getRuntimeConfig, } from "../../age-gate/controller";
import { getStatus, } from "../../age-gate/service";
import { isMuted, } from "../../chat/moderation";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { getChildLogger, } from "../../logger";
import { getActorContentRating, } from "../../middleware/nsfw-gate/access";
import { checkNsfwWithConsent, } from "../../middleware/nsfw-gate/consent";
import { isNsfwRating, } from "../../middleware/nsfw-gate/constants";
import { logNsfwEvent, } from "../../middleware/nsfw-gate/logging";
import { NsfwModerationService, } from "../../nsfw/moderation-service";
import { isNsfwGateReason, type NsfwGateReason, } from "../../nsfw/pii-redaction";
import { safeJsonStringify, } from "../../utils";
import { checkPromptInjection, } from "../../validation/prompt-injection";
import {
  ErrorCode,
  forbiddenResponse,
  HttpStatus,
  jsonError,
  jsonResponse,
} from "../http-utils";
import type { HttpStatusCode, } from "../http-utils";
import { AttachmentOwnershipError, verifyAttachmentsOwned, } from "./attachment-ownership";
import { attachMessageAttachments, } from "./post";

/** Attachment descriptor shape, matching MessageCreateBody.attachments. */
interface MessageAttachment {
  assetId: string;
  order?: number;
  caption?: string;
  label?: string;
}

/**
 * Two-step prompt/message injection validation for user-submitted content.
 *
 * Deterministic signal scan always; aux-LLM confirm only when suspicious.
 * Blocking requires both steps to agree, and the whole gate is opt-in via
 * the moderation hooks config (hooks.enableModerationHooks, default on).
 * @param config
 * @param database
 * @param content
 * @param userId
 * @param chatId
 * @returns 403 response when the message must be rejected; null to proceed
 */
export async function enforceInjectionGate(
  config: Config,
  database: Kysely<DB>,
  content: string,
  userId: string,
  chatId: string,
): Promise<Response | null> {
  if (config.hooks?.enableModerationHooks === false) { return null; }
  const injection = await checkPromptInjection(content, {
    config,
    db: database,
    userId,
    chatId,
  },);

  if (injection.verdict !== "blocked") { return null; }
  getChildLogger("messages/create",)?.warn(
    "Message blocked by injection validation",
    { chatId, signals: injection.signals, },
  );

  return jsonResponse(
    { error: "injection_detected", message: "Message rejected: prompt injection detected.", },
    403 as HttpStatusCode,
  );
}

function attachmentOwnershipForbidden(err: AttachmentOwnershipError,): Response {
  const payload = safeJsonStringify({ error: "forbidden", message: err.message, },);
  return new Response(payload.ok ? payload.value : "{}", {
    status: 403 as HttpStatusCode,
    headers: { "Content-Type": "application/json", },
  },);
}

/**
 * Validate every supplied attachment before any message write. Surfaces
 * ownership violations as the same 403 response as
 * {@link attachAttachmentsOrForbidden}; other failures rethrow.
 * @param database
 * @param attachments
 * @param ownerId
 * @returns 403 response on ownership violation; null when all are owned
 * @throws {Error}
 */
export async function verifyAttachmentsOrForbidden(
  database: Kysely<DB>,
  attachments: MessageAttachment[],
  ownerId: string,
): Promise<Response | null> {
  try {
    await verifyAttachmentsOwned(database, attachments, ownerId,);
    return null;
  } catch (err) {
    if (err instanceof AttachmentOwnershipError) { return attachmentOwnershipForbidden(err,); }
    throw err;
  }
}

/**
 * Attach validated message attachments to a freshly inserted message.
 * Attachment ownership violations are surfaced as a 403 response; other
 * failures rethrow.
 * @param database
 * @param messageId
 * @param attachments
 * @param ownerId
 * @returns 403 response on ownership violation; null on success
 * @throws {Error}
 */
export async function attachAttachmentsOrForbidden(
  database: Kysely<DB>,
  messageId: string,
  attachments: MessageAttachment[],
  ownerId: string,
): Promise<Response | null> {
  try {
    await attachMessageAttachments(database, messageId, attachments, ownerId,);
    return null;
  } catch (err) {
    if (err instanceof AttachmentOwnershipError) { return attachmentOwnershipForbidden(err,); }
    throw err;
  }
}

/**
 * Mute gate (TASK-chat-feature-moderation AC3): suppress a muted
 * participant's inbound traffic. Reads the live `muted_until` stamp on
 * `chat_participants` and defers to the pure `isMuted` predicate.
 * @param database
 * @param chatId
 * @param actorId Sending actor (session user).
 * @returns 403 response while the sender is muted; null to proceed.
 */
export async function enforceMuteGate(
  database: Kysely<DB>,
  chatId: string,
  actorId: string,
): Promise<Response | null> {
  const mutedRows = await database
    .selectFrom("chat_participants",)
    .select("muted_until",)
    .where("chat_id", "=", chatId,)
    .where("actor_id", "=", actorId,)
    .limit(1,)
    .execute();

  if (!isMuted(mutedRows[0] ?? null, Date.now(),)) { return null; }
  getChildLogger("messages/create",)?.info(
    "Message rejected: sender is muted",
    { chatId, actorId, },
  );

  return jsonResponse(
    { error: "forbidden", message: "You are muted in this chat", },
    403 as HttpStatusCode,
  );
}

/**
 * Age gate (theme-5 send-time enforcement): a minor who never passed the
 * shipped age-gate flow must not send into any chat — chat-create already
 * gates new chats, but joining an existing chat would bypass it. Disabled
 * gate is a no-op (null), mirroring `checkAgeGate` in chats/create.ts.
 * @param database
 * @param actorId Sending actor (session user).
 * @returns 403 response while the gate is unpassed; null to proceed.
 */
export async function enforceAgeGate(
  database: Kysely<DB>,
  actorId: string,
): Promise<Response | null> {
  const config = getRuntimeConfig();
  if (!config.enabled || config.mode === "none") { return null; }
  const user = await database
    .selectFrom("users",)
    .select(["birth_date", "age_gate_accepted_at",],)
    .where("id", "=", actorId,)
    .executeTakeFirst();

  const st = getStatus(config, user ?? null,);
  if (st.hasPassed) { return null; }

  getChildLogger("messages/create",)?.info(
    "Message rejected: age gate not passed",
    { actorId, },
  );

  return forbiddenResponse("Age gate not passed",);
}

/** Args for the chat-scoped consent verdict over every participant actor. */
export interface NsfwConsentChatActorsArgs {
  database: Kysely<DB>;
  config: Config;
  /** Session user whose consent and age are evaluated. */
  userId: string;
  chatId: string;
  surface: NsfwConsentGateArgs["surface"];
}

/**
 * Non-user participant actor ids for a chat — the character actors a
 * chat-targeted generation would run through. The requesting user's own
 * actor row is excluded (same `actor_id != userId` shape the regenerate
 * fallback uses).
 * @param database
 * @param chatId
 * @param userId
 * @returns participant actor ids, in insertion order
 */
export async function listChatNonUserActorIds(
  database: Kysely<DB>,
  chatId: string,
  userId: string,
): Promise<string[]> {
  const rows = await database
    .selectFrom("chat_participants",)
    .select("actor_id",)
    .where("chat_id", "=", chatId,)
    .where("actor_id", "!=", userId,)
    .execute();

  return rows.map((row,) => row.actor_id);
}

/**
 * Consent verdict for generation that targets the chat rather than one named
 * character: the EXISTING per-actor {@link enforceNsfwConsentGate} runs once
 * per participating character and the first rejection wins. A chat with no
 * non-user participants has no generation target to rate and passes.
 * @param args
 * @returns first 403 rejection, null when every character is allowed
 */
export async function enforceNsfwConsentForChatActors(
  args: NsfwConsentChatActorsArgs,
): Promise<Response | null> {
  const actorIds = await listChatNonUserActorIds(args.database, args.chatId, args.userId,);
  for (const actorId of actorIds) {
    const rejection = await enforceNsfwConsentGate({ ...args, actorId, },);
    if (rejection) { return rejection; }
  }

  return null;
}

/** Narrow a dynamic verdict reason to the closed, PII-safe audit vocabulary. */
function toAuditReason(reason: string | undefined,): NsfwGateReason {
  const base = (reason ?? "").replace(/:.*$/, "",);
  return isNsfwGateReason(base,) ? base : "verdict_unavailable";
}

/** Args for the shared send/forward/participant-add consent verdict. */
export interface NsfwConsentGateArgs {
  database: Kysely<DB>;
  config: Config;
  /** Session user whose consent and age are evaluated. */
  userId: string;
  chatId: string;
  /** Actor whose rating scopes the verdict. */
  actorId: string;
  surface: "send" | "forward" | "participant_add";
}

/** Verdict of the shared NSFW consent gate. */
export type NsfwConsentVerdict =
  | { allowed: true; reason?: undefined }
  | { allowed: false; reason: string };

/**
 * Shared consent verdict: skip logic, verdict, and audit logging.
 *
 * Skips (allows) non-NSFW chats and non-NSFW-rated actors; a verdict
 * infrastructure failure allows the write and audits it (Tuwunel policy).
 * @param args
 * @returns the verdict — `reason` is set only on denial
 */
export async function evaluateNsfwConsentGate(args: NsfwConsentGateArgs,): Promise<NsfwConsentVerdict> {
  const { database, config, userId, chatId, actorId, surface, } = args;
  const audit = ({ action, reason, verdictReason, }: {
    action: "allowed" | "blocked";
    reason: NsfwGateReason;
    verdictReason: string;
  },) =>
    logNsfwEvent(database, {
      userId,
      actorId,
      chatId,
      action,
      reason,
      metadata: { surface, reason: verdictReason, },
    }, config.nsfw?.piiSecret,);

  let allowed: boolean;
  let reason: string | undefined;
  try {
    // Ordinary (non-NSFW) chats must keep their existing send/invite contract.
    // Mirrors chat-create: only NSFW-enabled chats with an NSFW-rated actor
    // reach the consent verdict.
    const effective = await new NsfwModerationService(database,)
      .getEffectiveNsfw(chatId, userId,);

    if (!effective.enabled) { return { allowed: true, }; }
    if (!isNsfwRating(await getActorContentRating(database, actorId,),)) { return { allowed: true, }; }

    const verdict = await checkNsfwWithConsent({ database, config, userId, chatId, actorId, },);
    allowed = verdict.allowed;
    reason = verdict.reason;
  } catch (error) {
    getChildLogger("nsfw-gate",)?.warn(
      "NSFW consent verdict unavailable; allowing write",
      { chatId, surface, error: String(error,), },
    );

    await audit({ action: "allowed", reason: "verdict_unavailable", verdictReason: "verdict_unavailable", },);
    return { allowed: true, };
  }

  const stableReason = reason ?? "nsfw_denied";
  await audit({
    action: allowed ? "allowed" : "blocked",
    reason: allowed ? "verdict_allowed" : toAuditReason(stableReason,),
    verdictReason: allowed ? "verdict_allowed" : stableReason,
  },);

  if (allowed) { return { allowed: true, }; }

  return { allowed: false, reason: stableReason, };
}

/**
 * Single consent choke point: explicit denial → 403 with the stable reason
 * code; verdict infrastructure failure → allow + audit (Tuwunel policy).
 * @param args
 * @returns 403 response on denial, null when the write may proceed
 */
export async function enforceNsfwConsentGate(args: NsfwConsentGateArgs,): Promise<Response | null> {
  const verdict = await evaluateNsfwConsentGate(args,);
  if (verdict.allowed) { return null; }

  const stableReason = verdict.reason;

  // `reason` is the stable code Web/TUI already classify on. Elysia cleans
  // undeclared response fields against ErrorResponse, so carry it in the
  // declared `code` field (and keep the legacy prefix + `data` for callers
  // without that response schema).
  return jsonError({
    message: `NSFW access denied: ${stableReason}`,
    status: HttpStatus.Forbidden,
    code: stableReason as ErrorCode,
    data: { reason: stableReason, surface: args.surface, },
  },);
}
