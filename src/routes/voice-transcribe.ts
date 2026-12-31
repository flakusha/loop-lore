// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Browser-facing speech-to-text route (P1-D, closes the UC4 fallback in
 * `FIXED-remote-media-p0ii-voice-1224.md`).
 *
 * POST /api/v1/chats/:id/voice-notes/transcribe — multipart `file` upload of
 * one WAV recording; returns `{ transcript }` without storing anything (no
 * asset, no message). The frontend uses it only when the Web Speech API is
 * unsupported: the MediaRecorder voice note still sends as before, and this
 * transcript additionally fills the composer draft.
 *
 * Transcription delegates to the already-registered honkbox STT provider
 * (`stt:honkbox`, see `generation/audio/providers/honkbox-stt.ts`), which
 * accepts WAV bytes only — the browser transcodes MediaRecorder output to
 * WAV client-side (`chat-voice-notes.ts`). The transcribe function is
 * injectable so route tests can stub STT without a real honkbox/mic.
 */
import { Elysia, t, } from "elysia";
import { checkChatAccess, } from "../chat/service";
import { ensureAudioProviders, } from "../generation/audio/engine";
import {
  type HonkboxSttOutcome,
  type HonkboxSttProvider,
} from "../generation/audio/providers/honkbox-stt";
import { getAudioProvider, } from "../generation/audio/types";
import type { HonkboxProbeResult, } from "../integrations/honkbox/capabilities";
import type { HonkboxEndpoint, } from "../integrations/honkbox/endpoint";
import { getLogger, } from "../logger";
import { ErrorResponse, } from "../validation/schemas";
import { checkChatMembership, } from "./chat-membership-guard";
import { HttpStatus, type HttpStatusCode, jsonError, requireUserId, } from "./http-utils";
import { type ConfigHandlerOpts, requestAuth, } from "./http-utils/handler-context";

/** WAV mimes the honkbox STT provider accepts (it posts raw WAV bytes). */
const TRANSCRIBE_MIME_ALLOWLIST = new Set(["audio/wav", "audio/x-wav",],);

// Own STT-provider byte guard, independent of the shared upload cap in
// voice-notes.ts (a long voice note may now exceed this and still upload).
const MAX_TRANSCRIBE_BYTES = 5 * 1024 * 1024;

const tChatIdParams = t.Object({ id: t.String(), },);

/** One transcription call: WAV bytes in, typed STT outcome out. */
export type VoiceTranscribeFn = (request: {
  readonly audio: Uint8Array;
},) => Promise<HonkboxSttOutcome>;

/** Optional seams for tests; production resolves the registered provider. */
export interface VoiceTranscribeDeps {
  readonly transcribe?: VoiceTranscribeFn;
  /** Probe override for the lazy provider ensure (tests; no live network). */
  readonly probe?: (endpoint: HonkboxEndpoint,) => HonkboxProbeResult | Promise<HonkboxProbeResult>;
}

/**
 * Default STT: the `stt:honkbox` provider registered at startup by
 * `registerAudioProviders` (only present when honkbox probed OK with the
 * `audio_cpp` feature enabled). If boot has not registered it yet, resolve
 * the shared endpoint and ensure registration before answering 503.
 */
function registryTranscribe(opts: {
  database: ConfigHandlerOpts["database"];
  config: ConfigHandlerOpts["config"];
  probe?: VoiceTranscribeDeps["probe"];
},): VoiceTranscribeFn {
  return async (request,) => {
    let provider = getAudioProvider("stt:honkbox",) as
      | HonkboxSttProvider
      | undefined;

    if (!provider) {
      try {
        await ensureAudioProviders({
          database: opts.database,
          config: opts.config,
          ...(opts.probe ? { probe: opts.probe, } : {}),
        },);
      } catch (error) {
        getLogger().child({ module: "voice-transcribe", },).warn(
          "Failed to ensure audio providers",
          { error: error instanceof Error ? error.message : String(error,), },
        );
      }

      provider = getAudioProvider("stt:honkbox",) as
        | HonkboxSttProvider
        | undefined;
    }

    if (!provider || typeof provider.transcribe !== "function") {
      return {
        ok: false,
        error: "Speech-to-text is unavailable",
        status: HttpStatus.ServiceUnavailable,
      };
    }

    return provider.transcribe(request,);
  };
}

/**
 * @param __namedParameters.opts
 * @param __namedParameters.prefix
 * @param __namedParameters.deps
 */
export function voiceTranscribeRoutes(
  { opts, prefix = "/api", deps = {}, }: {
    opts: ConfigHandlerOpts;
    prefix?: string;
    deps?: VoiceTranscribeDeps;
  },
) {
  const { database, } = opts;
  const transcribe = deps.transcribe ??
    registryTranscribe({ database, config: opts.config, probe: deps.probe, },);

  return new Elysia({ name: "voice-transcribe", },).post(
    `${prefix}/chats/:id/voice-notes/transcribe`,
    async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }
      const chatId = ctx.params.id;

      const access = await checkChatAccess(
        database,
        chatId,
        userId,
        requestAuth(ctx,).userRole,
      );

      if (!access.ok) {
        return jsonError({
          message: "Chat not found",
          status: HttpStatus.NotFound,
        },);
      }

      // Transcription spends the STT provider budget scoped to the chat:
      // apply the shared write membership gate (readers of a public chat
      // trigger no provider call). Denial keeps the 404 shape above.
      const membership = await checkChatMembership(
        database,
        chatId,
        userId,
        requestAuth(ctx,).userRole,
      );

      if (!membership.ok) {
        return jsonError({
          message: "Chat not found",
          status: HttpStatus.NotFound,
        },);
      }

      const contentType = ctx.request.headers.get("content-type",) ?? "";
      if (!contentType.includes("multipart/form-data",)) {
        return jsonError({
          message: "Expected multipart/form-data",
          status: HttpStatus.BadRequest,
        },);
      }

      let formData: FormData;
      try {
        formData = await ctx.request.formData();
      } catch (error) {
        getLogger().child({ module: "voice-transcribe", },).error(
          "Failed to parse transcribe upload",
          error instanceof Error ? error : new Error(String(error,),),
        );

        return jsonError({
          message: "Failed to parse upload",
          status: HttpStatus.BadRequest,
        },);
      }

      const file = formData.get("file",);
      if (!file || !(file instanceof File)) {
        return jsonError({
          message: "file field is required",
          status: HttpStatus.BadRequest,
        },);
      }

      const mime = (file.type ?? "").toLowerCase();
      if (!TRANSCRIBE_MIME_ALLOWLIST.has(mime,)) {
        return jsonError({
          message: `Unsupported transcribe type: ${mime || "unknown"}`,
          status: HttpStatus.UnprocessableEntity,
        },);
      }

      if (file.size === 0) {
        return jsonError({
          message: "audio is required: pass WAV bytes",
          status: HttpStatus.BadRequest,
        },);
      }

      if (file.size > MAX_TRANSCRIBE_BYTES) {
        return jsonError({
          message: `Audio too large (max ${MAX_TRANSCRIBE_BYTES} bytes)`,
          status: HttpStatus.UnprocessableEntity,
        },);
      }

      const audio = new Uint8Array(await file.arrayBuffer(),);
      const outcome = await transcribe({ audio, },);

      if (!outcome.ok) {
        // Upstream detail stays server-side (it may echo endpoint config);
        // the browser gets a generic message with the provider's status.
        getLogger().child({ module: "voice-transcribe", },).error(
          "STT transcription failed",
          new Error(outcome.error,),
        );

        const status: HttpStatusCode = outcome.status >= 400 && outcome.status <= 599
          ? (outcome.status as HttpStatusCode)
          : HttpStatus.BadGateway;

        return jsonError({
          message: "Transcription failed",
          status,
        },);
      }

      return Response.json({ transcript: outcome.text, },);
    },
    {
      params: tChatIdParams,
      parse: "none",
      response: {
        200: t.Object({ transcript: t.String(), },),
        400: ErrorResponse,
        401: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
        500: ErrorResponse,
        502: ErrorResponse,
      },
      detail: {
        summary: "Transcribe a voice recording into composer text",
        description:
          "Multipart WAV upload (audio/wav, 5MB cap; violations → 422). Transcribes via the registered honkbox STT provider and returns { transcript } without storing audio. Auth + chat access required (404 when inaccessible).",
        tags: ["Chats", "Voice notes",],
      },
    },
  );
}
