// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Numeric request-body contract for the two audio generation routes
 * (`POST /api/v1/generation/audio/ambient` and `POST /api/v1/generation/audio`),
 * mirroring `src/generation/image-gen-body.ts`.
 *
 * Malformed numerics used to reach the provider path and surface as 500s;
 * validating here answers 400 before quota/provider work. Kept out of
 * `src/validation/schemas/` on purpose: the schema-fuzz generator scans that
 * directory, and this contract carries no cross-route reuse.
 * @module generation/audio-gen-body
 */
import { Value, } from "@sinclair/typebox/value";
import { t, } from "elysia";
import { AUDIO_MAX_SECONDS, } from "./audio-route-shared";

/** The numeric fields the boundary validates; everything else stays open. */
export const AudioGenNumericBody = t.Object({
  duration_sec: t.Optional(
    t.Number({
      minimum: 1,
      maximum: AUDIO_MAX_SECONDS,
      description: `Ambient track length in seconds (1..${AUDIO_MAX_SECONDS}).`,
    },),
  ),
  intensity: t.Optional(
    t.Number({
      minimum: 0,
      maximum: 1,
      description: "Ambient layer intensity (0..1).",
    },),
  ),
  seconds: t.Optional(
    t.Number({
      minimum: 1,
      maximum: AUDIO_MAX_SECONDS,
      description: `Prompted track length in seconds (1..${AUDIO_MAX_SECONDS}).`,
    },),
  ),
  seed: t.Optional(t.Number({ description: "Deterministic seed.", },),),
},);

/** The outcome of the body check. */
export type AudioGenBodyCheck = { ok: true } | { ok: false; fields: string[] };

const NUMERIC_KEYS = ["duration_sec", "intensity", "seconds", "seed",] as const;

/**
 * Validate the numeric request fields of either audio route at the boundary.
 * @param body - the raw request body
 * @returns ok, or the offending field names for the 400 message
 */
export function validateAudioGenNumericBody(body: unknown,): AudioGenBodyCheck {
  // Elysia's `t.Number` is a transform that decodes numeric strings, so a raw
  // typeof guard runs first: only real numbers may enter the schema check.
  const numeric = typeof body === "object" && body !== null ? body as Record<string, unknown> : {};
  for (const key of NUMERIC_KEYS) {
    const value = numeric[key];
    if (value !== undefined && typeof value !== "number") {
      return { ok: false, fields: [key,], };
    }
  }

  const fields: string[] = [];

  if (Value.Check(AudioGenNumericBody, body,)) {
    // TypeBox bounds reject out-of-range values, but its plain `t.Number`
    // fields pass NaN/Infinity through — the finite guard here is explicit.
    for (const key of NUMERIC_KEYS) {
      const value = numeric[key];
      if (value !== undefined && !Number.isFinite(value,)) {
        fields.push(key,);
      }
    }

    return fields.length === 0 ? { ok: true, } : { ok: false, fields, };
  }

  for (const issue of Value.Errors(AudioGenNumericBody, body,)) {
    // Issue paths are JSON pointers ("/seconds"); an empty path names the body.
    const segment = issue.path !== undefined && issue.path.length > 1 ? issue.path.slice(1,).split("/",)[0] : undefined;
    const name = segment !== undefined && segment.length > 0 ? segment : "body";
    if (!fields.includes(name,)) { fields.push(name,); }
  }

  return { ok: false, fields, };
}
