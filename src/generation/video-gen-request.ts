// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Video generation request shape and prompt helpers. Split from
 * video-gen-route.ts to keep the size gate green; behavior unchanged.
 */
import { Value, } from "@sinclair/typebox/value";
import { t, } from "elysia";
import type { SimpleTemplatePayload, } from "./template-types";

/**
 * Flat per-clip byte estimate for the PRE-PROVIDER quota gate, taken before
 * the output size is known. A short 720p clip is roughly this big; refusing
 * here avoids paying for a render this instance cannot store.
 */
export const ESTIMATED_VIDEO_BYTES = 50_000_000;
/** Max prompt length accepted per request. */
export const MAX_PROMPT = 2_000;

/** The numeric fields the boundary validates; everything else stays open. */
export const VideoGenNumericBody = t.Object({
  seconds: t.Optional(t.Number({ minimum: 0, description: "Clip length in seconds.", },),),
  frames: t.Optional(t.Integer({ minimum: 1, description: "Frame count override.", },),),
  width: t.Optional(t.Integer({ minimum: 1, description: "Width in pixels.", },),),
  height: t.Optional(t.Integer({ minimum: 1, description: "Height in pixels.", },),),
  steps: t.Optional(t.Number({ description: "Sampler steps.", },),),
  cfgScale: t.Optional(t.Number({ description: "Classifier-free guidance scale.", },),),
  seed: t.Optional(t.Number({ description: "Deterministic seed.", },),),
},);

/** The outcome of the body check. */
export type VideoGenBodyCheck = { ok: true } | { ok: false; fields: string[] };

/** The numeric keys the boundary guards before the schema check. */
const VIDEO_NUMERIC_KEYS = [
  "seconds",
  "frames",
  "width",
  "height",
  "steps",
  "cfgScale",
  "seed",
] as const;

/**
 * Validate the numeric request fields at the route boundary.
 * @param body - the raw request body
 * @returns ok, or the offending field names for the 400 message
 */
export function validateVideoGenNumericBody(body: unknown,): VideoGenBodyCheck {
  // Elysia's `t.Integer` is a transform that decodes numeric strings, so a
  // raw typeof guard runs first: only real numbers may enter the schema check.
  const numeric = typeof body === "object" && body !== null ? body as Record<string, unknown> : {};
  for (const key of VIDEO_NUMERIC_KEYS) {
    const value = numeric[key];
    if (value !== undefined && typeof value !== "number") {
      return { ok: false, fields: [key,], };
    }
  }

  const fields: string[] = [];

  if (Value.Check(VideoGenNumericBody, body,)) {
    // TypeBox's plain `t.Number` fields pass NaN/Infinity through — the
    // finite guard here is explicit.
    for (const key of VIDEO_NUMERIC_KEYS) {
      const value = numeric[key];
      if (value !== undefined && !Number.isFinite(value,)) {
        fields.push(key,);
      }
    }

    return fields.length === 0 ? { ok: true, } : { ok: false, fields, };
  }

  for (const issue of Value.Errors(VideoGenNumericBody, body,)) {
    // Issue paths are JSON pointers ("/width"); an empty path names the body.
    const segment = issue.path !== undefined && issue.path.length > 1 ? issue.path.slice(1,).split("/",)[0] : undefined;
    const name = segment !== undefined && segment.length > 0 ? segment : "body";
    if (!fields.includes(name,)) { fields.push(name,); }
  }

  return { ok: false, fields, };
}

/** Request body — prompt is required unless a template renders it. */
export interface VideoGenBody {
  prompt?: string;
  negative_prompt?: string;
  seed?: number;
  seconds?: number;
  frames?: number;
  width?: number;
  height?: number;

  /** ComfyUI sampling controls; fall back to workflow defaults when absent. */
  steps?: number;
  cfgScale?: number;
  sampler_name?: string;
  scheduler?: string;
  /** Picked ComfyUI model roles (checkpoint alias `model`, plus diffusion). */
  model?: string;
  diffusion?: string;
  clip?: string;
  vae?: string;
  clip_vision?: string;
  /** User template whose rendered body becomes the prompt. */
  templateId?: string;
  /** {{variable}} values for the template body. */
  context?: Record<string, string>;
  /** Chat the clip belongs to; linkage requires access. */
  chatId?: string;
  /** Message the clip belongs to; linkage requires access. */
  messageId?: string;
  /** Explicit per-request workflow; overrides the stored/config selection. */
  workflow?: string;
  /** LoRA config; validated then refused — the video path cannot apply LoRA. */
  lora?: unknown;
  /** Plain per-cut scenario for MiniMax FL/REF prompt conversion. */
  details?: string;
  shots?: string[];
  references?: string[];
  /** Epoch ms to park the job until (wait-vs-delay submit-time control). */
  scheduledFor?: number;
}

/**
 * Render a video template body by substituting {{variables}} from ctx.
 */
export function renderVideoPrompt(payload: SimpleTemplatePayload, ctx: Record<string, string>,): string {
  return payload.body
    .replace(/\{\{(\w+)\}\}/g, (_match, name: string,) => ctx[name] ?? "",)
    .trim();
}
