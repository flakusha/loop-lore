// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Honkbox TTS provider — `POST {base}/v1/synthesize`, WAV bytes out.
 *
 * Wire contract verified against honkbox `crates/api-types/src/api/audio.rs`:
 * JSON `{ model, text, voice?, sample_rate?, ttl_seconds? }` in, `audio/wav`
 * on success, plain text (or an OpenAI-shaped JSON envelope) on failure.
 * `srt`/`vtt` are STT transcription formats, never synthesis formats.
 */
import {
  type HonkboxProbeResult,
  isHonkboxFeatureEnabled,
  normalizeHonkboxBaseUrl,
} from "../../../integrations/honkbox/capabilities";
import { safeFetch, safeJsonStringify, } from "../../../utils";
import { safeFromUint8Array, } from "../../../utils/safe-buffer";
import type { AudioGenOutcome, AudioGenRequest, AudioProvider, } from "../types";

/** Options for {@link createHonkboxTtsProvider}. */
export interface HonkboxTtsOptions {
  /** `/v1`-inclusive honkbox base URL. */
  readonly baseUrl: string;
  /** Optional bearer credential. */
  readonly apiKey?: string;
  /** Capability probe from the shared helper; gates every request. */
  readonly probe: HonkboxProbeResult;
  /** Model slug; empty/omitted uses the server's configured default. */
  readonly model?: string;
  /** Voice id from `GET /v1/audio/voices`; omitted uses the server default. */
  readonly voice?: string;
  /** Request timeout in ms (default 30000). */
  readonly timeoutMs?: number;
}

/** Honkbox answers text/plain; OpenAI-shaped routes answer a JSON envelope. */
interface HonkboxErrorBody {
  readonly error?: { readonly message?: unknown };
  readonly message?: unknown;
}

/** Default request timeout. */
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Pull the server's own reason from a failed response without trusting its shape.
 * @param error - the safeFetch failure
 * @param fallback - transport message when the body has no usable detail
 * @returns the detail to show the caller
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
 * Create the honkbox TTS provider (id `tts:honkbox`). It is addressed
 * explicitly; ambient/music resolution keeps its local/ComfyUI order.
 * @param opts - endpoint, probe and optional model/voice overrides
 * @returns the provider
 */
export function createHonkboxTtsProvider(opts: HonkboxTtsOptions,): AudioProvider {
  const base = normalizeHonkboxBaseUrl(opts.baseUrl,);
  // Request-level direction wins over the provider configured voice; only
  // `speaker` maps to the wire voice id. Engine-family labels from the probe
  // are never sent as voice ids — omit `voice` so the server default applies.
  const configuredVoice = opts.voice?.trim() ? opts.voice : undefined;

  return {
    id: "tts:honkbox",
    async generate(request: AudioGenRequest,): Promise<AudioGenOutcome> {
      // The shared gate counts an absent/unsupported probe or `built: false`
      // as off: fail closed, never call an audio endpoint that may not exist.
      if (!isHonkboxFeatureEnabled(opts.probe, "audio_cpp",)) {
        return { ok: false, error: "Honkbox audio.cpp TTS is unavailable", status: 503, };
      }

      const text = request.prompt.trim();
      if (!text) {
        return { ok: false, error: "text is required: the text to synthesize", status: 400, };
      }

      const voice = request.voice?.speaker?.trim() ? request.voice.speaker : configuredVoice;

      const body = safeJsonStringify({
        model: opts.model ?? "",
        text,
        ...(voice ? { voice, } : {}),
      },);

      if (!body.ok) {
        return { ok: false, error: `TTS request could not be serialized: ${body.error.message}`, status: 500, };
      }

      const result = await safeFetch<Response>(`${base}/v1/synthesize`, {
        method: "POST",
        headers: {
          ...(opts.apiKey ? { Authorization: `Bearer ${opts.apiKey}`, } : {}),
          "Content-Type": "application/json",
        },
        body: body.value,
        timeout: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        stream: true,
        includeErrorBody: true,
        handle401: false,
      },);

      if (!result.ok) {
        return {
          ok: false,
          error: `Honkbox TTS failed: ${errorDetail(result.error, result.error.message,)}`,
          status: result.status ?? 502,
        };
      }

      // Success is a raw WAV byte stream — never JSON.
      const bytes = safeFromUint8Array(new Uint8Array(await result.data.arrayBuffer(),),);
      if (!bytes.ok) {
        return { ok: false, error: `Honkbox TTS audio too large: ${bytes.error.message}`, status: 502, };
      }

      return {
        ok: true,
        buffer: bytes.buffer,
        mimeType: result.data.headers.get("content-type",) ?? "audio/wav",
      };
    },
  };
}

/** Voices discovery deadline when the caller does not narrow it. */
export const HONKBOX_TTS_VOICES_TIMEOUT_MS = 3_000;

/** Voices cache TTL (ms); one entry per base URL. */
const VOICES_CACHE_TTL_MS = 60_000;

interface VoicesCacheEntry {
  readonly at: number;
  readonly voices: readonly string[];
}

const voicesCache = new Map<string, VoicesCacheEntry>();

/**
 * Bounded, cached `GET /v1/audio/voices` read. An empty `data[]` is a
 * legitimate answer (no voices advertised), never an error; transport/HTTP
 * failures also yield `[]` and are not cached, so the next call retries.
 * @param opts - endpoint, optional bearer and deadline
 * @returns the advertised voice ids (empty when none are advertised)
 */
export async function discoverHonkboxTtsVoices(opts: {
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly timeoutMs?: number;
},): Promise<readonly string[]> {
  const base = normalizeHonkboxBaseUrl(opts.baseUrl,);
  if (!base) { return []; }

  const cached = peekHonkboxTtsVoices(base,);
  if (cached !== undefined) { return cached; }

  const result = await safeFetch<{ data?: { id?: unknown }[] }>(`${base}/v1/audio/voices`, {
    timeout: opts.timeoutMs ?? HONKBOX_TTS_VOICES_TIMEOUT_MS,
    handle401: false,
    ...(opts.apiKey ? { headers: { Authorization: `Bearer ${opts.apiKey}`, }, } : {}),
  },);

  if (!result.ok || !Array.isArray(result.data.data,)) { return []; }

  const voices = result.data.data.flatMap((entry,) =>
    typeof entry?.id === "string" && entry.id.length > 0 ? [entry.id,] : []
  );

  voicesCache.set(base, { at: Date.now(), voices, },);
  return voices;
}

/**
 * The cached voices for one base URL, when discovery already ran.
 * @param baseUrl - `/v1`-inclusive honkbox base URL
 * @returns the cached ids, or undefined when nothing is cached (or stale)
 */
export function peekHonkboxTtsVoices(baseUrl: string,): readonly string[] | undefined {
  const base = normalizeHonkboxBaseUrl(baseUrl,);
  if (!base) { return undefined; }
  const hit = voicesCache.get(base,);
  if (!hit || Date.now() - hit.at >= VOICES_CACHE_TTL_MS) {
    if (hit) { voicesCache.delete(base,); }
    return undefined;
  }

  return hit.voices;
}
