// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Honkbox STT provider — thin `POST {base}/v1/transcribe` with raw WAV bytes
 * in and a typed `Transcript` out. `srt`/`vtt` use the documented multipart
 * `/v1/audio/transcriptions` twin (the only route that renders subtitles).
 * No VAD, capture or streaming pipeline lives here.
 *
 * Wire contract verified against honkbox `crates/api-types/src/api/audio.rs`
 * and `crates/server/src/routes/audio_upload.rs`.
 */
import {
  type HonkboxProbeResult,
  isHonkboxFeatureEnabled,
  normalizeHonkboxBaseUrl,
} from "../../../integrations/honkbox/capabilities";
import { safeFetch, } from "../../../utils";
import type { AudioGenFailure, AudioGenOutcome, AudioProvider, } from "../types";

/** One timestamped transcript segment (milliseconds). */
export interface HonkboxTranscriptSegment {
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
}

/** Typed honkbox transcript. */
export interface HonkboxTranscript {
  readonly backendId: string;
  readonly text: string;
  readonly segments: readonly HonkboxTranscriptSegment[];
  readonly millis: number;
}

/** Successful transcription: JSON transcript or rendered subtitle text. */
export interface HonkboxSttSuccess {
  readonly ok: true;
  readonly text: string;
  /** Present only for the default JSON response format. */
  readonly transcript?: HonkboxTranscript;
  /** MIME type of `text`. */
  readonly mimeType: string;
}

/** Failure reuses the existing audio outcome's error branch. */
export type HonkboxSttOutcome = HonkboxSttSuccess | AudioGenFailure;

/** Options for {@link createHonkboxSttProvider}. */
export interface HonkboxSttOptions {
  /** `/v1`-inclusive honkbox base URL. */
  readonly baseUrl: string;
  /** Optional bearer credential. */
  readonly apiKey?: string;
  /** Capability probe from the shared helper; gates every request. */
  readonly probe: HonkboxProbeResult;
  /** Model slug; omitted uses the first probed STT family, then server default. */
  readonly model?: string;
  /** Optional language hint. */
  readonly language?: string;
  /** Required for `audio/pcm-s16le`; WAV input carries its own rate. */
  readonly sampleRate?: number;
  /** Request timeout in ms (default 30000). */
  readonly timeoutMs?: number;
}

/** One transcription request. `audio` is WAV-encoded bytes. */
export interface HonkboxSttRequest {
  readonly audio: Uint8Array;
  /** `json` (default), `srt` or `vtt`. */
  readonly responseFormat?: "json" | "srt" | "vtt";
}

/** STT provider; `generate` exists only so it can share the audio registry. */
export interface HonkboxSttProvider extends AudioProvider {
  /** @param request - WAV bytes and optional subtitle format
   * @returns the typed transcript or failure
   */
  transcribe(request: HonkboxSttRequest,): Promise<HonkboxSttOutcome>;
}

/** Honkbox answers text/plain; OpenAI-shaped routes answer a JSON envelope. */
interface HonkboxErrorBody {
  readonly error?: { readonly message?: unknown };
  readonly message?: unknown;
}

/** Default request timeout. */
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * @param error - the safeFetch failure
 * @param fallback - transport message when the body has no usable detail
 * @returns the server's own reason, when it has one
 */
function errorDetail(error: Error & { body?: unknown }, fallback: string,): string {
  const body = error.body;
  if (typeof body === "string" && body.trim()) { return body.trim(); }
  if (body && typeof body === "object") {
    const parsed = body as HonkboxErrorBody;
    const detail = parsed.error?.message ?? parsed.message;
    if (typeof detail === "string" && detail.trim()) { return detail.trim(); }
  }

  return fallback;
}

/**
 * @param value - parsed JSON from `/v1/transcribe`
 * @returns the typed transcript, or undefined for an unexpected shape
 */
function parseTranscript(value: unknown,): HonkboxTranscript | undefined {
  if (!value || typeof value !== "object") { return undefined; }
  const row = value as Record<string, unknown>;
  if (typeof row.backend_id !== "string" || typeof row.text !== "string") { return undefined; }

  const segments: HonkboxTranscriptSegment[] = [];
  for (const raw of Array.isArray(row.segments,) ? row.segments : []) {
    if (!raw || typeof raw !== "object") { return undefined; }
    const segment = raw as Record<string, unknown>;
    if (
      typeof segment.start_ms !== "number" ||
      typeof segment.end_ms !== "number" ||
      typeof segment.text !== "string"
    ) {
      return undefined;
    }

    segments.push({ startMs: segment.start_ms, endMs: segment.end_ms, text: segment.text, },);
  }

  return {
    backendId: row.backend_id,
    text: row.text,
    segments,
    millis: typeof row.millis === "number" ? row.millis : 0,
  };
}

/**
 * Create the honkbox STT provider (id `stt:honkbox`).
 * @param opts - endpoint, probe and optional model/language overrides
 * @returns the provider
 */
export function createHonkboxSttProvider(opts: HonkboxSttOptions,): HonkboxSttProvider {
  const base = normalizeHonkboxBaseUrl(opts.baseUrl,);
  const families = opts.probe.ok
    ? opts.probe.capabilities.features.audioCpp?.sttFamilies ?? []
    : [];

  const model = opts.model ?? families[0];
  const auth: Record<string, string> = opts.apiKey ? { Authorization: `Bearer ${opts.apiKey}`, } : {};

  return {
    id: "stt:honkbox",
    async generate(): Promise<AudioGenOutcome> {
      return { ok: false, error: "stt:honkbox transcribes audio; use transcribe()", status: 400, };
    },
    async transcribe(request: HonkboxSttRequest,): Promise<HonkboxSttOutcome> {
      if (!isHonkboxFeatureEnabled(opts.probe, "audio_cpp",)) {
        return { ok: false, error: "Honkbox audio.cpp STT is unavailable", status: 503, };
      }

      if (!request.audio.byteLength) {
        return { ok: false, error: "audio is required: pass WAV bytes", status: 400, };
      }

      const format = request.responseFormat ?? "json";
      const fetchOpts = {
        method: "POST",
        timeout: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        includeErrorBody: true,
        handle401: false,
      } as const;

      if (format === "json") {
        const query = new URLSearchParams();
        if (model) { query.set("model", model,); }
        if (opts.language) { query.set("language", opts.language,); }
        if (opts.sampleRate !== undefined) { query.set("sample_rate", String(opts.sampleRate,),); }
        const qs = query.toString();

        const result = await safeFetch<unknown>(`${base}/v1/transcribe${qs ? `?${qs}` : ""}`, {
          ...fetchOpts,
          headers: { ...auth, "Content-Type": "audio/wav", },
          body: request.audio,
        },);

        if (!result.ok) {
          return {
            ok: false,
            error: `Honkbox STT failed: ${errorDetail(result.error, result.error.message,)}`,
            status: result.status ?? 502,
          };
        }

        const transcript = parseTranscript(result.data,);
        if (!transcript) {
          return { ok: false, error: "Honkbox STT returned an unexpected transcript", status: 502, };
        }

        return { ok: true, text: transcript.text, transcript, mimeType: "application/json", };
      }

      // ponytail: subtitles are a separate honkbox route, not a second pipeline.
      const form = new FormData();
      form.set("file", new Blob([new Uint8Array(request.audio,),], { type: "audio/wav", },), "audio.wav",);
      form.set("response_format", format,);
      if (model) { form.set("model", model,); }
      if (opts.language) { form.set("language", opts.language,); }
      if (opts.sampleRate !== undefined) { form.set("sample_rate", String(opts.sampleRate,),); }

      const result = await safeFetch<string>(`${base}/v1/audio/transcriptions`, {
        ...fetchOpts,
        headers: auth,
        body: form,
        parseJson: false,
      },);

      if (!result.ok) {
        return {
          ok: false,
          error: `Honkbox STT failed: ${errorDetail(result.error, result.error.message,)}`,
          status: result.status ?? 502,
        };
      }

      return {
        ok: true,
        text: result.data,
        mimeType: format === "srt" ? "application/x-subrip" : "text/vtt",
      };
    },
  };
}
