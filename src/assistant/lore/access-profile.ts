// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Lore Access Profiles
 *
 * The character-side value object of the lore access model
 * (epic-character-npc-lore-access): a `LoreAccessProfile` collects the TASK
 * tags a character has earned through history, skills, knowledge and
 * communication. Stored as a nullable JSON text column (`actors.lore_access`,
 * migration 022); a missing or unparsable column parses to the empty profile.
 *
 * The entry-side counterpart (`access_tags`) and the profile ∩ tag
 * intersection decision live in the downstream TASK-lore-entry-access-tags-
 * and-taxonomy / TASK-lore-access-intersection-logic slices; this module only
 * owns the shape, the storage round-trip and tag normalisation.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { safeJsonParse, safeJsonStringify, } from "../../utils";

/** Facet of experience an access tag can belong to. */
export type LoreAccessFacet =
  | "history"
  | "skills"
  | "knowledge"
  | "communication";

/** All facets, in canonical order. */
export const LORE_ACCESS_FACETS: readonly LoreAccessFacet[] = [
  "history",
  "skills",
  "knowledge",
  "communication",
] as const;

/** The four tag lists of a character's lore access. */
export interface LoreAccessProfile {
  /** Events the character experienced ("i-was-present-when-the-dragon-attacked"). */
  history: string[];
  /** Skills the character possesses ("herb-lore", "ancient-language"). */
  skills: string[];
  /** Facts the character learned ("house-amaryllis-rules-the-east"). */
  knowledge: string[];
  /** Characters/factions the character interacted with ("temple-priest"). */
  communication: string[];
}

/** Profile of a character with no earned access tags. */
export const EMPTY_LORE_ACCESS_PROFILE: LoreAccessProfile = {
  history: [],
  skills: [],
  knowledge: [],
  communication: [],
};

/**
 * Normalise a raw tag list: trim, drop empties, lowercase, dedupe and sort.
 * The lowercase fold matches the case-insensitive comparisons
 * `isLoreVisibleTo` already makes on scope subjects.
 * @param tags - raw tag values of unknown provenance
 * @returns the deduplicated, sorted, lowercased tags
 */
export function normalizeLoreAccessTags(tags: readonly unknown[],): string[] {
  const seen = new Set<string>();
  for (const tag of tags) {
    if (typeof tag !== "string") { continue; }
    const folded = tag.trim().toLowerCase();
    if (folded === "") { continue; }
    seen.add(folded,);
  }

  return [...seen,].sort();
}

/**
 * Parse the stored `actors.lore_access` JSON. A null/empty/unparsable or
 * wrongly-shaped column parses to the empty profile — pre-migration rows and
 * corrupt values both fail closed to "no earned tags" without throwing.
 * @param json - the raw column value
 * @returns the parsed profile
 */
export function parseLoreAccessProfile(
  json: string | null | undefined,
): LoreAccessProfile {
  if (!json) { return { ...EMPTY_LORE_ACCESS_PROFILE, }; }
  const result = safeJsonParse<Record<string, unknown>>(json,);
  if (!result.ok || !result.value || typeof result.value !== "object") {
    return { ...EMPTY_LORE_ACCESS_PROFILE, };
  }

  const parsed: LoreAccessProfile = { ...EMPTY_LORE_ACCESS_PROFILE, };
  for (const facet of LORE_ACCESS_FACETS) {
    const raw = result.value[facet];
    if (Array.isArray(raw,)) { parsed[facet] = normalizeLoreAccessTags(raw,); }
  }

  return parsed;
}

/**
 * Serialise a profile into the canonical storage form: facets in canonical
 * order, every tag list normalised, compact JSON.
 * @param profile - the profile to store
 * @returns the canonical JSON text for `actors.lore_access`
 * @throws when JSON serialization fails
 */
export function serializeLoreAccessProfile(
  profile: LoreAccessProfile,
): string {
  const canonical: LoreAccessProfile = { ...EMPTY_LORE_ACCESS_PROFILE, };
  for (const facet of LORE_ACCESS_FACETS) {
    canonical[facet] = normalizeLoreAccessTags(profile[facet] ?? [],);
  }

  const serialized = safeJsonStringify(canonical,);
  if (!serialized.ok) {
    throw new Error(`lore access profile serialization failed: ${serialized.error.message}`,);
  }

  return serialized.value;
}

/**
 * Read one actor's lore access profile. Unknown actors and pre-migration rows
 * (NULL column) both yield the empty profile.
 * @param db - typed Kysely instance
 * @param actorId - the actor whose profile to read
 * @returns the actor's profile
 * @throws when the database query rejects
 */
export async function fetchLoreAccessProfile(
  db: Kysely<DB>,
  actorId: string,
): Promise<LoreAccessProfile> {
  const row = await db
    .selectFrom("actors",)
    .select("lore_access",)
    .where("id", "=", actorId,)
    .executeTakeFirst();

  return parseLoreAccessProfile(row?.lore_access,);
}

/**
 * Persist one actor's lore access profile in canonical form. The actor row
 * must already exist — profiles belong to characters, never create actors.
 * @param db - typed Kysely instance
 * @param actorId - the actor whose profile to replace
 * @param profile - the new profile
 * @throws when the actor row does not exist or the update rejects
 */
export async function saveLoreAccessProfile(
  db: Kysely<DB>,
  actorId: string,
  profile: LoreAccessProfile,
): Promise<void> {
  const result = await db
    .updateTable("actors",)
    .set("lore_access", serializeLoreAccessProfile(profile,),)
    .where("id", "=", actorId,)
    .executeTakeFirst();

  if (Number(result.numUpdatedRows,) === 0) {
    throw new Error(`actor not found: ${actorId}`,);
  }
}
