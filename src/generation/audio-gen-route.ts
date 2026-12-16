// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * POST /api/audio/ambient — generate a layered ambient track from scene tags.
 *
 * Authorization mirrors image generation (BUG-generation-control-plane-routes-
 * lack-authorization): unauthenticated callers get 401, and chat linkage is
 * scoped to chats the caller may access (IDOR write).
 */
import type { Kysely, } from "kysely";
import { loadConfig, } from "../config/load";
import { AssetType, } from "../db/enums";
import type { DB, } from "../db/schema";
import { AUDIO_MAX_SECONDS, beginAudioRoute, persistGeneratedAudio, } from "./audio-route-shared";
import { generateAmbient, } from "./audio/ambient";
import { registerAudioProviders, } from "./audio/engine";
import { refuseIfStorageFull, } from "./route-guards";

/** Max scene tags accepted per request. */
const MAX_TAGS = 8;

interface AmbientGenBody {
  /** Scene tags (forest, night, rain, ...) — at least one required. */
  tags?: string[];
  /** Track length in seconds (default 30). */
  duration_sec?: number;
  /** Layer intensity 0..1 (default 0.5). */
  intensity?: number;
  /** Scene mood word injected into the layer prompt. */
  mood?: string;
  /** Generation seed. */
  seed?: number;
  /** Audio provider id (default: first configured ComfyUI, else local). */
  provider?: string;
  /** Chat the track belongs to; linkage requires access. */
  chatId?: string;
  /** Message the track belongs to; linkage requires access. */
  messageId?: string;
}

/**
 * @param body - Request body
 * @param database - DB handle (defaults to the process database)
 * @param userId - Authenticated user
 * @param userRole
 * @returns The asset payload, or an { error, status } JSON response.
 */
export async function handleAmbientGeneration(
  body: unknown,
  database?: Kysely<DB>,
  userId?: string,
  userRole?: string | null,
): Promise<Response> {
  const ctx = await beginAudioRoute<AmbientGenBody>(body, database, userId, userRole,);
  if (ctx instanceof Response) { return ctx; }
  const { req, db, discard, } = ctx;

  const tags = (req.tags ?? []).filter((t,): t is string => typeof t === "string" && t.trim().length > 0);
  if (tags.length === 0 || tags.length > MAX_TAGS) {
    return Response.json(
      { error: `tags must list 1..${MAX_TAGS} non-empty scene tags`, status: 400, },
      { status: 400, },
    );
  }

  const durationSec = req.duration_sec ?? 30;
  if (!Number.isFinite(durationSec,) || durationSec < 1 || durationSec > AUDIO_MAX_SECONDS) {
    return Response.json(
      { error: `duration_sec must be 1..${AUDIO_MAX_SECONDS}`, status: 400, },
      { status: 400, },
    );
  }

  if (req.intensity !== undefined && (!Number.isFinite(req.intensity,) || req.intensity < 0 || req.intensity > 1)) {
    return Response.json({ error: "intensity must be 0..1", status: 400, }, { status: 400, },);
  }

  const config = loadConfig();
  // Idempotent: registers "local" plus any configured ComfyUI provider.
  registerAudioProviders(config,);

  // Pre-provider quota gate: pay nothing for a track this instance cannot
  // store. Off by default (no budget row -> one query, no effect).
  const quotaRefusal = await refuseIfStorageFull({
    database: db,
    uploadDir: config.assets.uploadDir,
    estimatedBytes: Math.ceil(durationSec * 32_000 * 2,) + 44,
    assetType: AssetType.Audio,
  },);

  if (quotaRefusal) { return quotaRefusal; }

  let outcome;
  try {
    outcome = await generateAmbient({
      tags,
      durationSec,
      intensity: req.intensity,
      mood: typeof req.mood === "string" ? req.mood.slice(0, 200,) : undefined,
      seed: req.seed,
      provider: req.provider,
    },);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error,);
    return Response.json({ error: message, status: 400, }, { status: 400, },);
  }

  if (!outcome.ok) {
    return Response.json(
      { error: outcome.error, status: outcome.status, },
      { status: outcome.status, },
    );
  }

  return persistGeneratedAudio({
    db,
    userId: ctx.userId,
    uploadDir: config.assets.uploadDir,
    filenamePrefix: "ambient",
    mimeType: outcome.mimeType,
    buffer: outcome.buffer,
    altText: `Ambient scene audio: ${outcome.layers.map((l,) => l.tag).join(", ",)}`,
    label: "ambient",
    messageId: req.messageId,
    resolvedChatId: ctx.resolvedChatId,
    discard,
    extra: { seconds: outcome.seconds, provider: outcome.providerId, layers: outcome.layers, },
  },);
}
