// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * POST /api/v1/generation/audio — generate one audio track from a text prompt.
 *
 * Backs the `/sfx` and `/music` assistant commands: the command returns an
 * action, the frontend posts it here, and the track is persisted as an audio
 * asset linked to the requesting chat/message.
 *
 * Authorization mirrors the ambient route (BUG-generation-control-plane-routes-
 * lack-authorization): unauthenticated callers get 401, and chat linkage is
 * scoped to chats the caller may access (IDOR write).
 */
import type { Kysely, } from "kysely";
import { loadConfig, } from "../config/load";
import type { DB, } from "../db/schema";
import { AUDIO_MAX_SECONDS, beginAudioRoute, persistGeneratedAudio, } from "./audio-route-shared";
import { generateAudio, registerAudioProviders, resolveAudioProvider, } from "./audio/engine";
import { type AudioVoice, listAudioProviders, } from "./audio/types";
import { resolveWorkflowForUseCase, } from "./workflow-selection";

/** Max prompt length accepted per request. */
const MAX_PROMPT = 2_000;

/** Default track length when the caller does not ask for one. */
const DEFAULT_SECONDS = 30;

/** Max length accepted for optional TTS voice/speaker/emotion fields. */
const MAX_TTS_FIELD = 128;

interface AudioGenBody {
  /** Natural-language prompt for the audio model. */
  prompt?: string;
  /** Track length in seconds (default 30). */
  seconds?: number;
  /** Generation seed. */
  seed?: number;
  /** Optional voice id override for TTS providers. */
  voice?: string;
  /** Optional speaker label or voice choice for TTS providers. */
  speaker?: string;
  /** Optional delivery emotion for TTS providers. */
  emotion?: string;
  /** Audio provider id (default: first configured ComfyUI, else local). */
  provider?: string;
  /** Generation sub-type; `tts` makes the route prefer a TTS provider. */
  subtype?: "tts" | "sfx" | "music";
  /** Explicit workflow id; overrides the user's stored selection and config defaults. */
  workflow?: string;
  /** Chat the track belongs to; linkage requires access. */
  chatId?: string;
  /** Message the track belongs to; linkage requires access. */
  messageId?: string;
  /** Optional voice direction; `speaker` selects the provider voice id. */
  voice?: AudioVoice;
}

/** Max characters per voice direction field. */
const MAX_VOICE_CHARS = 120;

/**
 * Narrow the optional voice block.
 * @param raw - the request voice field
 * @returns undefined when absent/empty, the trimmed fields when valid, null when malformed
 */
function parseVoice(raw: AudioGenBody["voice"],): AudioVoice | undefined | null {
  if (raw === undefined) { return undefined; }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw,)) { return null; }
  const voice: AudioVoice = {};
  for (const key of ["speaker", "emotion", "tone", "pace",] as const) {
    const value = raw[key];
    if (value === undefined) { continue; }
    if (typeof value !== "string" || value.length > MAX_VOICE_CHARS) { return null; }
    const trimmed = value.trim();
    if (trimmed) { voice[key] = trimmed; }
  }

  return Object.keys(voice,).length > 0 ? voice : undefined;
}

type OptionalTtsFields = { ok: true; voice?: string; speaker?: string; emotion?: string } | {
  ok: false;
  error: string;
};

/** Validate optional TTS fields and trim them; blank means absent. */
function parseOptionalTtsFields(req: AudioGenBody,): OptionalTtsFields {
  const values: { voice?: string; speaker?: string; emotion?: string } = {};
  for (const field of ["voice", "speaker", "emotion",] as const) {
    const raw: unknown = req[field];
    if (raw === undefined || raw === null) { continue; }
    if (typeof raw !== "string") { return { ok: false, error: `${field} must be a string`, }; }
    const trimmed = raw.trim();
    if (!trimmed) { continue; }
    if (trimmed.length > MAX_TTS_FIELD) {
      return { ok: false, error: `${field} must be 1..${MAX_TTS_FIELD} characters`, };
    }

    values[field] = trimmed;
  }

  return { ok: true, ...values, };
}

/**
 * Generate one audio track from a prompt and persist it as an asset.
 * @param body - Request body
 * @param database
 * @param userId
 * @param userRole
 * @returns The generated asset, or an error response.
 */
export async function handleAudioGeneration(
  body: unknown,
  database?: Kysely<DB>,
  userId?: string,
  userRole?: string | null,
): Promise<Response> {
  const ctx = await beginAudioRoute<AudioGenBody>(body, database, userId, userRole,);
  if (ctx instanceof Response) { return ctx; }
  const { req, db, discard, } = ctx;

  const prompt = typeof req.prompt === "string" ? req.prompt.trim() : "";
  if (!prompt || prompt.length > MAX_PROMPT) {
    return Response.json(
      { error: `prompt must be 1..${MAX_PROMPT} characters`, status: 400, },
      { status: 400, },
    );
  }

  const voice = parseVoice(req.voice,);
  if (voice === null) {
    return Response.json(
      { error: `voice fields must be strings of at most ${MAX_VOICE_CHARS} characters`, status: 400, },
      { status: 400, },
    );
  }

  const seconds = req.seconds ?? DEFAULT_SECONDS;
  if (!Number.isFinite(seconds,) || seconds < 1 || seconds > AUDIO_MAX_SECONDS) {
    return Response.json(
      { error: `seconds must be 1..${AUDIO_MAX_SECONDS}`, status: 400, },
      { status: 400, },
    );
  }

  const config = loadConfig();
  // Idempotent: registers "local" plus any configured ComfyUI provider.
  registerAudioProviders(config,);

  // A voice request or explicit tts subtype: without a provider, prefer a
  // registered TTS provider over the ambient/music order (ComfyUI → local).
  const wantsTts = voice !== undefined || req.subtype === "tts";
  const provider = req.provider ??
    (wantsTts ? listAudioProviders().find((id,) => id.startsWith("tts:",)) : undefined);

  const resolved = resolveAudioProvider({ provider, },);
  if (!resolved.ok) {
    return Response.json({ error: resolved.error, status: resolved.status, }, { status: resolved.status, },);
  }

  // "local" is a procedural texture bank, not a prompt model: a prompt-driven
  // request needs an operator-configured audio provider. The ambient route
  // stays the procedural path.
  if (resolved.provider.id === "local") {
    return Response.json(
      {
        error: "No audio provider configured — add a ComfyUI audio workflow under generation.providers.audio",
        status: 501,
      },
      { status: 501, },
    );
  }

  // ComfyUI provider ids are `comfyui:<workflow from config>`, so the suffix is
  // the configured workflow to fall back to when the user has no selection.
  const configuredWorkflow = resolved.provider.id.startsWith("comfyui:",)
    ? resolved.provider.id.slice("comfyui:".length,)
    : undefined;

  const bodyWorkflow = typeof req.workflow === "string" && req.workflow.trim()
    ? req.workflow.trim()
    : undefined;

  let workflow = bodyWorkflow;
  if (!workflow) {
    workflow = await resolveWorkflowForUseCase({
      database: db,
      userId: ctx.userId,
      useCase: "audio.generate",
      fallback: configuredWorkflow,
    },) ?? configuredWorkflow;
  }

  const request = {
    prompt,
    seconds: Math.round(seconds,),
    seed: typeof req.seed === "number" && Number.isFinite(req.seed,) ? req.seed : undefined,
    workflow,
    ...(voice ? { voice, } : {}),
  };

  const outcome = await generateAudio({ request, provider, },);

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
    filenamePrefix: "audio",
    mimeType: outcome.mimeType,
    buffer: outcome.buffer,
    altText: `Generated audio: ${prompt}`,
    label: "audio",
    messageId: req.messageId,
    resolvedChatId: ctx.resolvedChatId,
    discard,
    extra: { seconds: Math.round(seconds,), provider: resolved.provider.id, },
  },);
}
