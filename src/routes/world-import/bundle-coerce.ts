// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pure bundle-row coercion/remap helpers for the world bundle import.
 * Split out of bundle.ts so the transactional import stays under the file
 * size gate; none of these touch the database.
 */
import { getLogger, type Logger, } from "../../logger";
import { jsonStringifyOr, safeJsonParse, } from "../../utils";

const importLog = (): Logger => getLogger().child({ module: "world-import", },);

/**
 * Coerce a bundle enum field to its vocabulary. An out-of-vocabulary value
 * falls back to the default (logged) instead of the unchecked `as` cast that
 * persisted arbitrary strings or tripped a CHECK constraint as a raw 500.
 * @param value - the raw bundle value
 * @param allowed - the enum value map
 * @param field - the bundle field name, for the coercion log line
 * @param fallback - the default used when the value is absent or invalid
 */
export function enumOr<T extends string,>(
  value: unknown,
  allowed: Record<string, T>,
  field: string,
  fallback: T,
): T {
  const match = Object.entries(allowed,).find((entry,) => entry[1] === value);
  if (match) { return match[1]; }
  if (value !== undefined && value !== null) {
    importLog().warn("world bundle enum coerced to default", {
      field,
      value: String(value,),
      fallback,
    },);
  }

  return fallback;
}

/**
 * Remap a stored lore `audience_scope` location subject through the imported
 * location id map. An unmapped location subject clears the scope instead of
 * keeping a foreign id; malformed JSON is preserved untouched so odd stored
 * data cannot abort the import.
 * @param raw - the bundle row's audience_scope JSON string
 * @param locationIdMap - old location id -> new location id
 * @returns the remapped JSON string, null when cleared, or raw when untouched
 */
export function remapAudienceScope(raw: string | null, locationIdMap: Map<string, string>,): string | null {
  if (!raw) { return raw; }
  const parsed = safeJsonParse<unknown>(raw,);
  if (!parsed.ok || !parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value,)) {
    return raw;
  }

  const scope = parsed.value as Record<string, unknown>;
  const subject = scope.subject;
  if (!subject || typeof subject !== "object" || Array.isArray(subject,)) { return raw; }
  const subjectRecord = subject as Record<string, unknown>;
  if (subjectRecord.kind !== "location") { return raw; }
  const oldId = typeof subjectRecord.locationId === "string" ? subjectRecord.locationId : null;
  const newId = oldId ? locationIdMap.get(oldId,) : undefined;
  if (!newId) { return null; }
  subjectRecord.locationId = newId;
  return jsonStringifyOr(scope, raw,);
}

/**
 * Remap quest reward `unlockQuests` ids through the pre-assigned quest map.
 * Unmapped ids are dropped and all other reward fields are preserved; malformed
 * JSON is kept verbatim.
 * @param raw - the bundle row's rewards JSON string
 * @param questIdMap - old quest id -> new quest id
 * @returns the remapped rewards JSON string
 */
export function remapQuestRewards(raw: string, questIdMap: Map<string, string>,): string {
  const parsed = safeJsonParse<unknown>(raw,);
  if (!parsed.ok || !parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value,)) {
    return raw;
  }

  const rewards = parsed.value as Record<string, unknown>;
  if (!Array.isArray(rewards.unlockQuests,)) { return raw; }
  rewards.unlockQuests = rewards.unlockQuests.flatMap((oldId,) => {
    const mapped = typeof oldId === "string" ? questIdMap.get(oldId,) : undefined;
    return mapped ? [mapped,] : [];
  },);

  return jsonStringifyOr(rewards, raw,);
}
