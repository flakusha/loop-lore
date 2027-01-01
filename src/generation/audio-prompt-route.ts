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
import { AssetType, } from "../db/enums";
import type { DB, } from "../db/schema";
import { validateAudioGenNumericBody, } from "./audio-gen-body";
import { assertTtsInputWithinLimit, TTS_INPUT_MAX_CHARS, } from "./audio-prompt-profiles";
import { beginAudioRoute, persistGeneratedAudio, } from "./audio-route-shared";
import { generateAudio, listAudioTtsVoices, registerAudioProviders, resolveAudioProvider, } from "./audio/engine";
import { type AudioVoice, listAudioProviders, } from "./audio/types";
import { refuseIfStorageFull, } from "./route-guards";
import { resolveWorkflowForUseCase, } from "./workflow-selection";

/** Max prompt length accepted per request. */
const MAX_PROMPT = 2_000;

/** Default track length when the caller does not ask for one. */
const DEFAULT_SECONDS = 30;

interface AudioGenBody {
  /** Natural-language prompt for the audio model. */
  prompt?: string;
  /** Track length in seconds (default 30). */
  seconds?: number;
  /** Generation seed. */
  seed?: number;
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

/**
 * Validate the request prompt. TTS intent allows up to TTS_INPUT_MAX_CHARS
 * (rejected via assertTtsInputWithinLimit, never clamped); other subtypes keep
 * the 1..MAX_PROMPT cap.
 * @param raw - the request prompt field
 * @param wantsTts - whether the request is TTS intent
 * @returns the trimmed prompt, or the error message to return as 400
 */
function validatePrompt(
  raw: unknown,
  wantsTts: boolean,
): { prompt: string; error?: string } {
  const rawPrompt = typeof raw === "string" ? raw : "";
  const prompt = rawPrompt.trim();
  if (!prompt) {
    const maxChars = wantsTts ? TTS_INPUT_MAX_CHARS : MAX_PROMPT;
    return { prompt, error: `prompt must be 1..${maxChars} characters`, };
  }

  if (wantsTts) {
    try {
      assertTtsInputWithinLimit(rawPrompt,);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error,);
      return { prompt, error: message, };
    }
  } else if (prompt.length > MAX_PROMPT) {
    return { prompt, error: `prompt must be 1..${MAX_PROMPT} characters`, };
  }

  return { prompt, };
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

  const bodyCheck = validateAudioGenNumericBody(body,);
  if (!bodyCheck.ok) {
    return Response.json(
      { error: `Invalid request field(s): ${bodyCheck.fields.join(", ",)}`, status: 400, },
      { status: 400, },
    );
  }

  // A voice request or explicit tts subtype: TTS input allows up to
  // TTS_INPUT_MAX_CHARS and is rejected before quota/provider work, never clamped.
  const wantsTts = req.voice !== undefined || req.subtype === "tts";
  const promptCheck = validatePrompt(req.prompt, wantsTts,);
  if (promptCheck.error) {
    return Response.json({ error: promptCheck.error, status: 400, }, { status: 400, },);
  }

  const prompt = promptCheck.prompt;

  const voice = parseVoice(req.voice,);
  if (voice === null) {
    return Response.json(
      { error: `voice fields must be strings of at most ${MAX_VOICE_CHARS} characters`, status: 400, },
      { status: 400, },
    );
  }

  const seconds = req.seconds ?? DEFAULT_SECONDS;

  const config = loadConfig();
  // Idempotent: registers "local" plus any configured ComfyUI provider.
  registerAudioProviders(config,);

  // Pre-provider quota gate: pay nothing for a track this instance cannot
  // store. Off by default (no budget row -> one query, no effect).
  const quotaRefusal = await refuseIfStorageFull({
    database: db,
    uploadDir: config.assets.uploadDir,
    estimatedBytes: Math.ceil(seconds * 32_000 * 2,) + 44,
    assetType: AssetType.Audio,
  },);

  if (quotaRefusal) { return quotaRefusal; }

  // Without an explicit provider, a TTS request prefers a registered TTS
  // provider over the ambient/music order (ComfyUI → local).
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
    seed: req.seed,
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

/**
 * List advertised TTS voice ids for the chat voice picker.
 * Authenticated like generation; fail-closed empty list when no Honkbox
 * TTS provider is registered or discovery advertises nothing.
 * @param userId - Authenticated caller id; undefined gets 401.
 * @returns `{ voices }` or the 401 envelope.
 */
export async function handleAudioVoices(userId?: string,): Promise<Response> {
  if (!userId) {
    return Response.json({ error: "Unauthorized", status: 401, }, { status: 401, },);
  }

  registerAudioProviders(loadConfig(),);
  const voices = await listAudioTtsVoices();
  return Response.json({ voices: [...voices,], },);
}
