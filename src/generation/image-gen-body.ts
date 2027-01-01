// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Numeric request-body contract for `POST /api/v1/generation/image`
 * (TypeBox, mirroring `src/validation/schemas/image-edit.ts`).
 *
 * Malformed numerics used to reach provider dispatch and surface as a 502
 * "generation failed" (or a silent zero-image run for `n <= 0`); validating
 * here answers 400 before the quota gate and any provider work. Kept out of
 * `src/validation/schemas/` on purpose: the schema-fuzz generator scans that
 * directory, and this contract carries no cross-route reuse.
 * @module generation/image-gen-body
 */
import { Value, } from "@sinclair/typebox/value";
import { t, } from "elysia";

/** The numeric fields the boundary validates; everything else stays open. */
export const ImageGenNumericBody = t.Object({
  width: t.Optional(
    t.Integer({
      minimum: 32,
      multipleOf: 32,
      description: "Width in pixels — a positive multiple of 32.",
    },),
  ),
  height: t.Optional(
    t.Integer({
      minimum: 32,
      multipleOf: 32,
      description: "Height in pixels — a positive multiple of 32.",
    },),
  ),
  n: t.Optional(
    t.Integer({
      minimum: 1,
      maximum: 4,
      description: "How many images to generate (1..4).",
    },),
  ),
  steps: t.Optional(t.Number({ description: "Sampler steps.", },),),
  cfgScale: t.Optional(t.Number({ description: "Classifier-free guidance scale.", },),),
  seed: t.Optional(t.Number({ description: "Deterministic seed.", },),),
},);

/** The outcome of the body check. */
export type ImageGenBodyCheck = { ok: true } | { ok: false; fields: string[] };

/**
 * Validate the numeric request fields at the route boundary.
 * @param body - the raw request body
 * @returns ok, or the offending field names for the 400 message
 */
export function validateImageGenNumericBody(body: unknown,): ImageGenBodyCheck {
  // Elysia\x27s `t.Integer` is a transform that decodes numeric strings, so a
  // raw typeof guard runs first: only real numbers may enter the schema check.
  const numeric = typeof body === "object" && body !== null ? body as Record<string, unknown> : {};
  for (const key of ["width", "height", "n", "steps", "cfgScale", "seed",] as const) {
    const value = numeric[key];
    if (value !== undefined && typeof value !== "number") {
      return { ok: false, fields: [key,], };
    }
  }

  const fields: string[] = [];

  if (Value.Check(ImageGenNumericBody, body,)) {
    // TypeBox rejects the integer constraints above, but its plain `t.Number`
    // fields pass NaN/Infinity through — the finite guard here is explicit.
    for (const key of ["steps", "cfgScale", "seed",] as const) {
      const value = numeric[key];
      if (value !== undefined && !Number.isFinite(value,)) {
        fields.push(key,);
      }
    }

    return fields.length === 0 ? { ok: true, } : { ok: false, fields, };
  }

  for (const issue of Value.Errors(ImageGenNumericBody, body,)) {
    // Issue paths are JSON pointers ("/width"); an empty path names the body.
    const segment = issue.path !== undefined && issue.path.length > 1 ? issue.path.slice(1,).split("/",)[0] : undefined;
    const name = segment !== undefined && segment.length > 0 ? segment : "body";
    if (!fields.includes(name,)) { fields.push(name,); }
  }

  return { ok: false, fields, };
}
