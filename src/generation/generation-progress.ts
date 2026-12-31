// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Generation progress -> SSE event mapper (P0-iii).
 *
 * Pure mapping from server-internal ComfyUI numeric progress samples
 * (`comfyui-progress.ts`, filtered per prompt/client) to the additive
 * `generation.progress` event pushed beside status events on the existing
 * per-chat generation SSE stream (`generation-routes/stream.ts` via
 * `StreamBuffer`). Poll/status endpoints stay authoritative: a dead progress
 * socket or an unsubscribed chat simply yields no events.
 *
 * Preview availability: neither inspected ComfyUI surface exposes
 * intermediate outputs — the `/ws` handler in `comfyui-progress.ts` parses
 * only numeric `progress` frames (non-string/binary frames are dropped) and
 * `/history` is terminal-state only. So production samples never carry a
 * preview; the field exists for a future source that actually exposes one.
 * The mapper sanitizes a caller-supplied preview and never fabricates one.
 */
import { safeJsonStringify, } from "../utils";
import type { ComfyUIProgressEvent, } from "./providers/comfyui-progress";
import { getBuffer, } from "./stream-buffer";

/** Optional intermediate-output preview. At least one field must be valid. */
export interface GenerationProgressPreview {
  readonly assetRef?: string;
  readonly dataUrl?: string;
}

/** Wire payload of a `generation.progress` SSE frame. */
export interface GenerationProgressEvent {
  readonly type: "generation.progress";
  readonly jobId?: string;
  readonly promptId: string;
  readonly percent: number | null;
  readonly stage?: string;
  readonly preview?: GenerationProgressPreview;
}

/** Attribution a caller knows beyond the raw sample. */
export interface GenerationProgressAttribution {
  readonly jobId?: string;
  readonly preview?: GenerationProgressPreview;
}

/** Cap on an inline data-URL preview so one frame cannot crowd the 1 MB ring. */
const MAX_PREVIEW_DATA_URL_CHARS = 100_000;

/**
 * Percent for a sample: integer 0..100, or null when the sample's max is
 * not a positive finite number (or value is not finite) — the stage still
 * flows so the UI can show indeterminate progress.
 * @param sample - raw ComfyUI progress sample
 * @returns clamped integer percent, or null
 */
function progressPercent(sample: ComfyUIProgressEvent,): number | null {
  if (!Number.isFinite(sample.value,) || !Number.isFinite(sample.max,) || sample.max <= 0) {
    return null;
  }

  return Math.min(100, Math.max(0, Math.round(sample.value / sample.max * 100,),),);
}

/**
 * Keep only a usable preview: a non-empty assetRef, or an image data URL of
 * sane size. Anything else is dropped rather than forwarded.
 * @param preview - candidate preview from the caller
 * @returns sanitized preview, or undefined when nothing usable remains
 */
function sanitizePreview(preview?: GenerationProgressPreview,): GenerationProgressPreview | undefined {
  if (!preview) { return undefined; }
  if (
    typeof preview.dataUrl === "string" &&
    preview.dataUrl.length <= MAX_PREVIEW_DATA_URL_CHARS &&
    /^data:image\/[a-z0-9.+-]+;base64,/i.test(preview.dataUrl,)
  ) {
    return { dataUrl: preview.dataUrl, };
  }

  if (typeof preview.assetRef === "string" && preview.assetRef.length > 0) {
    return { assetRef: preview.assetRef, };
  }

  return undefined;
}

/**
 * Map one ComfyUI progress sample to a `generation.progress` event.
 * @param sample - raw sample (value/max, node as stage, prompt attribution)
 * @param attribution - optional job id and preview from the caller
 * @returns the typed SSE payload
 */
export function mapGenerationProgress(
  sample: ComfyUIProgressEvent,
  attribution: GenerationProgressAttribution = {},
): GenerationProgressEvent {
  const stage = typeof sample.node === "string" && sample.node.trim().length > 0
    ? sample.node
    : undefined;

  const preview = sanitizePreview(attribution.preview,);
  return {
    type: "generation.progress",
    ...(attribution.jobId ? { jobId: attribution.jobId, } : {}),
    promptId: sample.promptId,
    percent: progressPercent(sample,),
    ...(stage ? { stage, } : {}),
    ...(preview ? { preview, } : {}),
  };
}

/** Minimal buffer surface the publisher needs (StreamBuffer satisfies it). */
export interface GenerationProgressBuffer {
  append(type: string, payload: { html: string },): number;
}

/**
 * Append one mapped progress event to a generation stream buffer.
 * @param buffer - destination StreamBuffer
 * @param sample - raw ComfyUI progress sample
 * @param attribution - optional job id / preview
 * @returns the mapped event that was appended
 */
export function publishGenerationProgress(
  buffer: GenerationProgressBuffer,
  sample: ComfyUIProgressEvent,
  attribution: GenerationProgressAttribution = {},
): GenerationProgressEvent {
  const event = mapGenerationProgress(sample, attribution,);
  const payload = safeJsonStringify(event,);
  buffer.append("generation.progress", { html: payload.ok ? payload.value : "{}", },);
  return event;
}

/**
 * Publish to a chat's live generation buffer when one exists (the
 * job-status-bridge precedent: never create an orphan buffer no browser is
 * reading; poll/status remains the fallback). No-op returns null.
 * @param chatId - chat whose SSE buffer receives the event
 * @param sample - raw ComfyUI progress sample
 * @param attribution - optional job id / preview
 * @returns the mapped event, or null when no buffer is subscribed
 */
export function emitGenerationProgressToChat(
  chatId: string,
  sample: ComfyUIProgressEvent,
  attribution: GenerationProgressAttribution = {},
): GenerationProgressEvent | null {
  const buffer = getBuffer(chatId,);
  if (!buffer) { return null; }
  return publishGenerationProgress(buffer, sample, attribution,);
}
