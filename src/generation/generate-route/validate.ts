// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Generation Route — request validation + chat-access authorization.
 *
 * Split from handler.ts (pure refactor, no behavior change): the guard
 * runs server-side before any provider/prompt work — default-deny on
 * missing fields, non-member callers, and malformed optionals.
 */

import type { Kysely, } from "kysely";
import { checkChatAccess, } from "../../chat/service";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import type { RateLimiter, } from "../../middleware/rate-limit";
import { forbiddenResponse, jsonError, notFoundResponse, requireUserId, } from "../../routes/http-utils";
import { enforceAgeGate, enforceNsfwConsentGate, } from "../../routes/messages/guards";
import { storyStateIsPaused, } from "../auto-gen/cascade-pause-watcher";
import {
  acquireConcurrency,
  concurrencyRejection,
  gateRequestRate,
  rateLimitRejection,
  resolveLimitsPolicy,
} from "../flow-control";
import { isGenerationHeld, } from "../global-hold";
import { validatePromptArray, } from "./prompt-limits";
import type { GenerateRequest, } from "./types";

/** Inputs for {@link validateGenerateRequest}. */
interface ValidateOpts {
  input: GenerateRequest;
  database: Kysely<DB>;
  userId?: string;
  userRole?: string | null;
  /** Required: callers must thread the request-scoped config so the NSFW consent gate cannot be bypassed via a fallback load. */
  config: Config;
  /** Client IP for the per-IP request-rate fallback (per-user key wins). */
  clientIp?: string;
  /** Request-rate limiter override (tests); defaults to the cached production limiter. */
  requestLimiter?: RateLimiter;
}

/**
 * Validate required fields and authorize the caller against `chatId`.
 * @returns the error Response to send, or null when the request may proceed
  * @param {ValidateOpts} {
  input,
  database,
  userId,
  userRole,
}
*/
export async function validateGenerateRequest({
  input,
  database,
  userId,
  userRole,
  config,
  clientIp,
  requestLimiter,
}: ValidateOpts,): Promise<Response | null> {
  // ── Validate required fields ───────────────────────────
  // NOTE: `body as GenerateRequest` cast is unchecked for nested objects.
  // Sub-objects (repetitionDetection, policyDetection, responseLimit) are
  // consumed downstream — invalid values may cause runtime errors.

  if (!input.chatId || typeof input.chatId !== "string") {
    return jsonError({ message: "chatId is required", status: 400, },);
  }

  if (!input.parentMessageId || typeof input.parentMessageId !== "string") {
    return jsonError({ message: "parentMessageId is required", status: 400, },);
  }

  if (!input.actorId || typeof input.actorId !== "string") {
    return jsonError({ message: "actorId is required", status: 400, },);
  }

  if (!input.idempotencyKey || typeof input.idempotencyKey !== "string") {
    return jsonError({ message: "idempotencyKey is required", status: 400, },);
  }

  // ── Authorization: chat access ─────────────────────────
  // Cross-user write guard: only admin, creator, or a participant of
  // `chatId` may trigger generation (BUG-generation-control-plane-routes-lack-authorization).
  const authUserId = requireUserId({ userId, },);
  if (typeof authUserId !== "string") { return authUserId; }
  const access = await checkChatAccess(database, input.chatId, authUserId, userRole,);
  if (!access.ok) { return forbiddenResponse(); }

  const ageRejection = await enforceAgeGate(database, authUserId,);
  if (ageRejection) { return ageRejection; }

  const consentRejection = await enforceNsfwConsentGate({
    database,
    config,
    userId: authUserId,
    chatId: input.chatId,
    actorId: input.actorId,
    surface: "send",
  },);

  if (consentRejection) { return consentRejection; }

  // Per-chat hold: a paused chat refuses NEW generations. In-flight ones
  // run to completion (the cascade watcher aborts its own depths; the
  // primary route never starts new work). 409 + CONFLICT tells the UI
  // to render a disabled state instead of a spinner.
  const chatRow = await database
    .selectFrom("chats",)
    .select("story_state",)
    .where("id", "=", input.chatId,)
    .executeTakeFirst();

  if (chatRow !== undefined && storyStateIsPaused(chatRow.story_state,)) {
    return jsonError({ message: "Chat is paused - resume to generate", status: 409, },);
  }

  // Global hold: operator kill-switch for NEW generations. Read fresh from
  // system_config so the flip takes effect without restart; in-flight
  // generations are untouched. Checked after auth so outsiders keep the
  // 403 (no hold-state oracle for non-members).
  if (await isGenerationHeld(database,)) {
    return jsonError({ message: "Generation is paused by the operator - try again later", status: 409, },);
  }

  // Flow regulation: tiered concurrency semaphore (per-user / per-chat /
  // global) over the cancellation-tracker registry. Reject-fast by default
  // (409 with the contended scope); `generation.limits.queueHold` switches a
  // scope to a bounded hold. Runs after auth (outsiders keep the 403) and
  // before the idempotency guard so a regulated request creates no attempt
  // row and no in-memory entry. Legacy `generation.flowControl` caps still
  // apply via the limits fallback.
  const limits = resolveLimitsPolicy(config,);
  const contended = await acquireConcurrency({ chatId: input.chatId, userId, policy: limits, },);
  if (contended !== null) {
    const cap = contended === "global"
      ? limits.maxConcurrentGlobal
      : contended === "chat"
      ? limits.maxConcurrentPerChat
      : limits.maxConcurrentPerUser;

    return concurrencyRejection(contended, cap,);
  }

  // `chatId` authorization does NOT cover `actorId`: the caller picks which
  // actor generates, so a participant of chat A could name any actor in the
  // deployment and speak as it inside chat A. Gate the target the same way
  // `recordTurnSkip` does (chat/service/crud/turn-skip.ts:93-102) — the actor
  // must be a participant of the very chat being generated. Membership, not
  // ownership: admins, group casts, regenerate (actorId read from the parent
  // variant row) and impersonation (the impersonator's own participant row is
  // the actorId; the impersonated character is excluded from generation) all
  // satisfy it. Without this, an unauthorized actorId resolves to no role row
  // and `gatePluginToolsByRole(null)` hands back the full plugin tool list.
  const participant = await database
    .selectFrom("chat_participants",)
    .select("actor_id",)
    .where("chat_id", "=", input.chatId,)
    .where("actor_id", "=", input.actorId,)
    .executeTakeFirst();

  if (!participant) { return notFoundResponse("Actor is not a participant of this chat",); }
  const promptRejection = promptArrayRejection(input,);
  if (promptRejection !== null) { return promptRejection; }

  if (input.provider !== undefined && typeof input.provider !== "string") {
    return jsonError({ message: "provider must be a string", status: 400, },);
  }

  if (input.modelId !== undefined && typeof input.modelId !== "string") {
    return jsonError({ message: "modelId must be a string", status: 400, },);
  }

  if (input.format !== undefined && typeof input.format !== "string") {
    return jsonError({ message: "format must be a string", status: 400, },);
  }

  if (input.spoilerFree !== undefined && typeof input.spoilerFree !== "boolean") {
    return jsonError({ message: "spoilerFree must be a boolean", status: 400, },);
  }

  if (input.resourceId !== undefined && (typeof input.resourceId !== "string" || !input.resourceId)) {
    return jsonError({ message: "resourceId must be a non-empty string", status: 400, },);
  }

  // The provisioned resource owns provider selection: callWithResource ignores
  // input.provider, so an explicit pin is rejected instead of silently dropped.
  if (input.resourceId !== undefined && input.provider !== undefined) {
    return jsonError({ message: "provider cannot be combined with resourceId", status: 400, },);
  }

  // Request-rate budget (opt-in via generation.limits.requestRate, off by
  // default). Runs LAST so consumed budget always corresponds to admitted
  // requests — post-gate skips above never charge the bucket.
  return generationRequestRateRejection({ userId, clientIp, limits, requestLimiter, },);
}

/**
 * Size guard for an explicit prompt array.
 *
 * An explicit prompt bypasses the assembler token budget, so its size is
 * capped here — the one boundary both dispatch paths share.
 * @param input - The request as received.
 * @returns the 400 response, or null when the prompt is within the caps
 */
function promptArrayRejection(input: GenerateRequest,): Response | null {
  if (input.prompt === undefined) { return null; }

  if (!Array.isArray(input.prompt,)) {
    return jsonError({ message: "prompt must be an array", status: 400, },);
  }

  const promptError = validatePromptArray(input.prompt,);
  if (promptError !== null) {
    return jsonError({ message: promptError, status: 400, },);
  }

  return null;
}

/**
 * Opt-in sliding-window request-rate check (null when disabled or admitted).
 * @param userId - caller identity; wins over clientIp when present
 * @param clientIp - fallback key for callers without identity
 * @param limits - the resolved limits
 * @param requestLimiter - test seam; defaults to the cached production limiter
 * @returns the 429 response, or null when the request may proceed
 */
function generationRequestRateRejection(
  { userId, clientIp, limits, requestLimiter, }: {
    userId?: string;
    clientIp?: string;
    limits: ReturnType<typeof resolveLimitsPolicy>;
    requestLimiter?: RateLimiter;
  },
): Response | null {
  const rate = gateRequestRate({
    userId,
    clientIp,
    windowMs: limits.requestRate.windowMs,
    maxRequests: limits.requestRate.maxRequests,
    limiter: requestLimiter,
  },);

  if (rate !== null && !rate.allowed) { return rateLimitRejection(rate,); }

  return null;
}
