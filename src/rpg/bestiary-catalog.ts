// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Application-layer validation for the 074 bestiary catalog JSON columns.
 *
 * The `category` vocabulary and the `behaviour_json` shape are enforced here
 * (TypeScript + insert-time checks) rather than in deeper SQLite CHECKs,
 * matching how `monster_templates` JSON fields are handled in
 * ./bestiary — the DB stores opaque text and this module is the contract.
 */

/** Species category vocabulary, mirroring the migration's CHECK. */
export const BESTIARY_CATEGORIES = ["flora", "fauna", "monster",] as const;

export type BestiaryCategory = (typeof BESTIARY_CATEGORIES)[number];

/**
 * Whether `value` is a valid species category.
 * @param value
 */
export function validateBestiaryCategory(value: unknown,): value is BestiaryCategory {
  return (
    typeof value === "string" &&
    (BESTIARY_CATEGORIES as readonly string[]).includes(value,)
  );
}

/** Behaviour profile stored in `bestiary_entries.behaviour_json`. */
export interface BestiaryBehaviour {
  /** 0 (docile) to 1 (always hostile). */
  aggressiveness: number;
  /** 0 (instinct-driven) to 1 (sapient). */
  intellect: number;
  /** 0 (hostile) to 1 (fully friendly). */
  friendliness: number;
  /** Free-form diet description. */
  diet: string;
  /** Free-form activity schedule description (e.g. "nocturnal"). */
  schedule: string;
  /** Whether the species defends a territory. */
  territorial: boolean;
  /** Typical group size, >= 1. */
  pack: number;
}

const BEHAVIOUR_SCORE_KEYS = ["aggressiveness", "intellect", "friendliness",] as const;

/**
 * Whether `value` is a well-shaped {@link BestiaryBehaviour}: every key
 * present, attitude scores finite in [0, 1], diet/schedule non-empty
 * strings, `pack` a positive integer.
 * @param value
 */
export function validateBestiaryBehaviour(value: unknown,): value is BestiaryBehaviour {
  if (typeof value !== "object" || value === null || Array.isArray(value,)) { return false; }
  const shape = value as Record<string, unknown>;

  for (const key of BEHAVIOUR_SCORE_KEYS) {
    const score = shape[key];
    if (typeof score !== "number" || !Number.isFinite(score,) || score < 0 || score > 1) {
      return false;
    }
  }

  if (typeof shape.diet !== "string" || shape.diet.trim() === "") { return false; }
  if (typeof shape.schedule !== "string" || shape.schedule.trim() === "") { return false; }
  if (typeof shape.territorial !== "boolean") { return false; }
  if (typeof shape.pack !== "number" || !Number.isInteger(shape.pack,) || shape.pack < 1) {
    return false;
  }

  return true;
}

/**
 * Parse a persisted `behaviour_json` column, returning null when the text is
 * not valid JSON or fails the shape contract. Callers decide their own
 * fallback so no silent default row is invented here.
 * @param raw
 */
export function parseBestiaryBehaviour(raw: unknown,): BestiaryBehaviour | null {
  if (typeof raw !== "string") { return null; }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw,);
  } catch {
    return null;
  }
  return validateBestiaryBehaviour(parsed,) ? (parsed as BestiaryBehaviour) : null;
}
