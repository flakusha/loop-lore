// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * POST /api/v1/generation/blender - one synchronous Blender run on the
 * selected backend (honkbox, or the local headless bridge). The typed job
 * runs headless; on success the GLB lands as a model asset linked to the
 * caller's chat/message. There is no automatic failover: a selected backend
 * that cannot serve the request is a named 501.
 */

import type { Kysely, } from "kysely";
import type { AssetLinkInput, } from "../assets/service/types";
import { loadConfig, } from "../config/load";
import { getDatabase, } from "../db/index";
import type { DB, } from "../db/schema";
import {
  type BlenderJobRequest,
  HonkboxBlenderUnavailableError,
} from "../integrations/honkbox/blender";
import { HonkboxCapabilityUnavailableError, } from "../integrations/honkbox/provider";
import {
  BlenderBackendInvalidRequestError,
  BlenderBackendUnavailableError,
  resolveBlenderBackend,
} from "./blender-backend";
import { chatPausedResponse, isChatPaused, } from "./chat-pause";
import { isGenerationHeld, } from "./global-hold";
import { resolveGenerationChat, } from "./route-guards";

/** Blender submit passthrough plus the chat/message links the asset takes. */
interface BlenderGenBody {
  readonly manifest?: unknown;
  readonly input?: unknown;
  readonly stages?: unknown;
  readonly params?: BlenderJobRequest["params"];
  readonly engine?: unknown;
  readonly output?: unknown;
  readonly chatId?: string;
  readonly messageId?: string;
  readonly idempotencyKey?: unknown;
}

/**
 * @param body - Blender job fields plus optional chat/message link targets
 * @param database
 * @param userId
 * @param userRole
 * @returns the persisted model asset, or a status-coded refusal
 */
export async function handleBlenderGeneration(
  body: unknown,
  database?: Kysely<DB>,
  userId?: string,
  userRole?: string | null,
): Promise<Response> {
  const req = body as BlenderGenBody;

  if (!userId) {
    return Response.json({ error: "Authentication required", status: 401, }, { status: 401, },);
  }

  const db = database ?? getDatabase();
  const resolvedChatId = await resolveGenerationChat(db, req, userId, userRole,);
  if (resolvedChatId instanceof Response) { return resolvedChatId; }

  if (
    req.idempotencyKey !== undefined &&
    (typeof req.idempotencyKey !== "string" ||
      req.idempotencyKey.length === 0 ||
      req.idempotencyKey.length > 128)
  ) {
    return Response.json(
      { error: "idempotencyKey must be a 1..128 character string", status: 400, },
      { status: 400, },
    );
  }

  // Global hold after chat/message-linkage authorization so a paused system
  // never masks its 403/404 refusals; before backend work.
  if (await isGenerationHeld(db,)) {
    return Response.json({ error: "Generation is paused by the operator - try again later", status: 409, }, {
      status: 409,
    },);
  }

  // Per-chat pause hold after chat auth (no pause oracle) and before backend work.
  if (resolvedChatId && await isChatPaused(db, resolvedChatId,)) { return chatPausedResponse(); }

  const config = loadConfig();
  const resolution = await resolveBlenderBackend({ config, database: db, },);
  if (!resolution.ok) {
    return Response.json({ error: resolution.reason, status: 501, }, { status: 501, },);
  }

  const backend = resolution.backend;

  const links: AssetLinkInput[] = [
    ...(req.messageId
      ? [{ entityType: "message" as const, entityId: req.messageId, label: "generated", },]
      : []),
    ...(resolvedChatId
      ? [{ entityType: "chat" as const, entityId: resolvedChatId, label: "generated", },]
      : []),
  ];

  const jobOptions = {
    database: db,
    uploadDir: config.assets.uploadDir,
    ownerId: userId,
    links,
    ...(req.idempotencyKey === undefined ? {} : { idempotencyKey: req.idempotencyKey as string, }),
  };

  const submitted = await backendCall(() =>
    backend.submit({
      manifest: req.manifest,
      input: req.input,
      stages: req.stages,
      ...(req.params === undefined ? {} : { params: req.params, }),
      engine: req.engine,
      output: req.output,
    } as BlenderJobRequest, jobOptions,)
  );

  if (submitted instanceof Response) { return submitted; }

  const collected = await backendCall(() => backend.collect(submitted.jobId, jobOptions,));
  if (collected instanceof Response) { return collected; }

  if (!collected.ok) {
    const status = collected.reason === "cancelled" ? 409 : 502;
    return Response.json({ error: collected.detail, status, }, { status, },);
  }

  return Response.json({
    data: {
      id: collected.asset.id,
      url: `/api/v1/assets/${collected.asset.id}/raw`,
      filename: collected.asset.filename,
      mimeType: collected.asset.mime_type,
      artifactId: collected.artifactId,
      sizeBytes: collected.sizeBytes,
    },
  },);
}

/** Map a backend throw to its status-coded refusal. */
function blenderErrorResponse(error: unknown,): Response {
  // A malformed Blender request is the caller's fault; a capability that
  // vanished between resolution and dispatch is 501 for this backend; a
  // genuine transport/probe failure is the provider's (502).
  if (error instanceof HonkboxBlenderUnavailableError || error instanceof BlenderBackendInvalidRequestError) {
    return Response.json({ error: error.message, status: 400, }, { status: 400, },);
  }

  if (error instanceof HonkboxCapabilityUnavailableError || error instanceof BlenderBackendUnavailableError) {
    return Response.json({ error: error.message, status: 501, }, { status: 501, },);
  }

  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error,);
  return Response.json({ error: detail, status: 502, }, { status: 502, },);
}

/** Run one backend call, mapping a thrown error to its refusal response. */
async function backendCall<T,>(call: () => Promise<T>,): Promise<T | Response> {
  try {
    return await call();
  } catch (error) {
    return blenderErrorResponse(error,);
  }
}
