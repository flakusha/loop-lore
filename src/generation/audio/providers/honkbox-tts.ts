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
  /** Voice id; omitted uses the first probed TTS family, then the server default. */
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
  const families = opts.probe.ok
    ? opts.probe.capabilities.features.audioCpp?.ttsFamilies ?? []
    : [];

  const voice = opts.voice ?? families[0];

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
