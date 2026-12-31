// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Character-template canonical-extras seeding
 * (TASK-char-template-full-model-coverage):
 * starting stat block + behavioral dimensions/voice via the existing
 * internal-traits service.
 *
 * Idempotent: seeding only runs on the create path (re-seed skips by stable
 * template id), the stats ensure reuses/creates the single
 * `character_stats` row, and internal-traits goes through the service
 * `upsert`. Invalid aspiration enum values throw (surfaced as seed errors
 * by the caller) rather than silently writing rows the service type rejects.
 */
import type { Kysely, } from "kysely";
import type { CharacterTemplate, } from "../../config/sections/characters/types";
import type { DB, } from "../../db/schema";
import { ensureCharacterStats, } from "../../rpg/level/award";
import { CharacterInternalTraitsService, } from "../services/internal-traits";
import type { Aspiration, } from "../services/internal-traits/types";

/**
 * Seed the template's declared stat block and internal traits.
 * @param database
 * @param actorId — the just-created actor's stable template id
 * @param template
 * @throws {Error} On unknown aspiration visibility/priority values
 */
export async function persistTemplateCanonicalExtras(
  database: Kysely<DB>,
  actorId: string,
  template: CharacterTemplate,
): Promise<void> {
  await seedTemplateStats(database, actorId, template.stats,);
  await seedTemplateInternalTraits(database, actorId, template.internal_traits,);
}

const STAT_COLUMNS = [
  "str",
  "dex",
  "con",
  "int",
  "wis",
  "cha",
  "hp",
  "max_hp",
  "mp",
  "max_mp",
  "ac",
  "speed",
] as const;

async function seedTemplateStats(
  database: Kysely<DB>,
  actorId: string,
  stats: CharacterTemplate["stats"],
): Promise<void> {
  if (!stats) { return; }
  await ensureCharacterStats(database, actorId,);
  const entries = STAT_COLUMNS.filter((col,) => stats[col] !== undefined);
  if (entries.length === 0) { return; }
  await database.updateTable("character_stats",)
    .set(Object.fromEntries(entries.map((col,) => [col, stats[col],]),),)
    .where("actor_id", "=", actorId,)
    .execute();
}

async function seedTemplateInternalTraits(
  database: Kysely<DB>,
  actorId: string,
  traits: CharacterTemplate["internal_traits"],
): Promise<void> {
  if (!traits) { return; }
  const aspirations = (traits.aspirations ?? []).map((a, i,): Aspiration => {
    const visibility = a.visibility ?? "hinted";
    if (visibility !== "hidden" && visibility !== "hinted" && visibility !== "open") {
      throw new Error(`aspiration ${a.goal}: unknown visibility ${visibility}`,);
    }

    const priority = a.priority ?? "medium";
    if (priority !== "high" && priority !== "medium" && priority !== "low") {
      throw new Error(`aspiration ${a.goal}: unknown priority ${priority}`,);
    }

    return {
      id: `aspiration-${i + 1}`,
      goal: a.goal,
      plans: a.plans ?? [],
      visibility,
      priority,
      progress: a.progress ?? 0,
    };
  },);

  await new CharacterInternalTraitsService(database,).upsert(actorId, {
    aspirations,
    moralDisposition: traits.moral_disposition,
    autonomyPreferences: traits.autonomy,
    copingMechanisms: traits.coping,
    approachTendencies: traits.approach,
    voicePatterns: traits.voice,
    visibility: traits.visibility,
  },);
}
