// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Deterministic prompt construction for entity image generation.
 *
 * Pure and dependency-free, so the generation backend and the frontend
 * image-generator dialog can share one implementation. Style wording reuses
 * the emotion-avatar portrait convention
 * (`src/characters/services/emotion-avatar-service/single-generation.ts`).
 */

/** Entity kinds that can request a generated image. */
export type EntityImageKind = "character" | "world" | "location";

/** Aspect presets returned alongside the prompt. */
export type ImageAspect = "square" | "portrait" | "landscape";

/** Minimal entity description accepted by {@link buildEntityImagePrompt}. */
export interface EntityImageSpec {
  kind: EntityImageKind;
  name: string;
  summary?: string;
  personality?: string;
  appearance?: string;
  outfit?: string;
  lore?: string;
  worldName?: string;
  contentRating?: string;
}

/** Prompt payload consumed by the image generator. */
export interface EntityImagePrompt {
  prompt: string;
  negativePrompt: string;
  aspect: ImageAspect;
}

const KIND_STYLE: Record<EntityImageKind, string> = {
  character: "character portrait, detailed face, high quality",
  world: "fantasy world landscape artwork, highly detailed, high quality",
  location: "detailed environment concept art, highly detailed, high quality",
};

const KIND_NEGATIVE: Record<EntityImageKind, string> = {
  character: "blurry, low quality, deformed, extra limbs, bad anatomy, multiple characters, text, watermark",
  world: "blurry, low quality, people, characters, text, watermark",
  location: "blurry, low quality, people, characters, text, watermark",
};

const KIND_ASPECT: Record<EntityImageKind, ImageAspect> = {
  character: "portrait",
  world: "landscape",
  location: "square",
};

/**
 * Trim a field, treating blank strings as absent.
 * @param value
 * @returns trimmed text or undefined
 */
function clean(value: string | undefined,): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Build a deterministic image prompt for a character, world or location.
 * Absent or blank fields are omitted; the same spec always yields the same
 * prompt, negative prompt and aspect preset.
 * @param spec - entity fields to describe
 * @returns prompt, negative prompt and aspect preset
 */
export function buildEntityImagePrompt(spec: EntityImageSpec,): EntityImagePrompt {
  const name = clean(spec.name,);
  const appearance = clean(spec.appearance,);
  const outfit = clean(spec.outfit,);
  const personality = clean(spec.personality,);
  const summary = clean(spec.summary,);
  const lore = clean(spec.lore,);
  const worldName = clean(spec.worldName,);
  const rating = clean(spec.contentRating,);

  const parts = [
    KIND_STYLE[spec.kind],
    name,
    appearance,
    outfit ? `wearing ${outfit}` : undefined,
    personality ? `personality: ${personality}` : undefined,
    summary,
    lore,
    worldName && spec.kind !== "world" ? `from the world of ${worldName}` : undefined,
    rating ? `${rating} content` : undefined,
  ];

  return {
    prompt: parts.filter((part,): part is string => part !== undefined).join(", ",),
    negativePrompt: KIND_NEGATIVE[spec.kind],
    aspect: KIND_ASPECT[spec.kind],
  };
}
