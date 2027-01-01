// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Ranking override document: admin-controlled source/metric kill switches,
 * Auto pins, excludes, and hard bans. One versioned JSON value in
 * `system_config`, cached in a boot-time holder so the hot path never reads
 * the DB. Malformed stored JSON degrades to "no overrides", never an implicit
 * pin. Applying the overrides is in `ranking-gate`.
 */
import type { Kysely, } from "kysely";
import { getConfigValue, setConfig, } from "../admin/config";
import type { DB, } from "../db/schema";
import { getLogger, } from "../logger";
import { asError, isRecord, safeJsonParse, safeJsonStringify, } from "../utils";
import type { Capability, } from "./ranking-metric";
import { isCapability, METRICS, parseMetric, } from "./ranking-metric";
import { isKnownSource, } from "./ranking-sources";

/** system_config key holding the versioned override document. */
export const RANKING_OVERRIDES_CONFIG_KEY = "ranking.overrides";

/** A pin or exclude; a missing capability applies to every capability. */
export interface RankingSubjectOverride {
  subject: string;
  capability?: Capability;
}

/** A hard ban on one model subject. */
export interface RankingBan {
  subject: string;
}

/** The parsed override document (version 1). */
export interface RankingOverrides {
  readonly version: 1;
  readonly disabledSources: readonly string[];
  readonly disabledMetrics: readonly string[];
  readonly pins: readonly RankingSubjectOverride[];
  readonly excludes: readonly RankingSubjectOverride[];
  readonly bans: readonly RankingBan[];
}

/** Neutral document: nothing disabled, pinned, excluded, or banned. */
export const EMPTY_RANKING_OVERRIDES: RankingOverrides = {
  version: 1,
  disabledSources: [],
  disabledMetrics: [],
  pins: [],
  excludes: [],
  bans: [],
};

/** Validation outcome; errors are safe to return to an admin client. */
export type RankingOverridesParseResult =
  | { ok: true; value: RankingOverrides }
  | { ok: false; errors: readonly string[] };

function stringList(value: unknown, field: string, errors: string[],): string[] {
  if (value === undefined) { return []; }
  if (!Array.isArray(value,)) {
    errors.push(`${field} must be an array`,);
    return [];
  }

  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.trim() === "") {
      errors.push(`${field} entries must be non-empty strings`,);
      continue;
    }

    out.push(entry.trim(),);
  }

  return out;
}

function subjectList(
  value: unknown,
  field: string,
  errors: string[],
  allowCapability: boolean,
): RankingSubjectOverride[] {
  if (value === undefined) { return []; }
  if (!Array.isArray(value,)) {
    errors.push(`${field} must be an array`,);
    return [];
  }

  const out: RankingSubjectOverride[] = [];
  for (const entry of value) {
    if (!isRecord(entry,) || typeof entry.subject !== "string" || entry.subject.trim() === "") {
      errors.push(`${field} entries need a non-empty subject`,);
      continue;
    }

    const item: RankingSubjectOverride = { subject: entry.subject.trim(), };
    if (allowCapability && entry.capability !== undefined) {
      if (typeof entry.capability !== "string" || !isCapability(entry.capability,)) {
        errors.push(`${field} capability is not a known capability`,);
        continue;
      }

      item.capability = entry.capability;
    }

    out.push(item,);
  }

  return out;
}

/**
 * Validate an override document. Unknown sources, capabilities, and metrics
 * are rejected; metric names are normalized to their canonical form.
 * @param value - untrusted JSON value
 */
export function parseRankingOverrides(value: unknown,): RankingOverridesParseResult {
  if (!isRecord(value,)) { return { ok: false, errors: ["overrides must be an object",], }; }
  const errors: string[] = [];
  if (value.version !== 1) { errors.push("version must be 1",); }

  const disabledSources = stringList(value.disabledSources, "disabledSources", errors,).filter((source,) => {
    if (isKnownSource(source,)) { return true; }
    errors.push(`unknown ranking source: ${source}`,);
    return false;
  },);

  const disabledMetrics = stringList(value.disabledMetrics, "disabledMetrics", errors,)
    .map((metric,) => parseMetric(metric,).canonical)
    .filter((metric,) => {
      if (METRICS[metric] !== undefined) { return true; }
      errors.push(`unknown ranking metric: ${metric}`,);
      return false;
    },);

  const pins = subjectList(value.pins, "pins", errors, true,);
  const excludes = subjectList(value.excludes, "excludes", errors, true,);
  const bans = subjectList(value.bans, "bans", errors, false,).map(({ subject, },) => ({ subject, }));

  if (errors.length > 0) { return { ok: false, errors, }; }
  return {
    ok: true,
    value: {
      version: 1,
      disabledSources: [...new Set(disabledSources,),],
      disabledMetrics: [...new Set(disabledMetrics,),],
      pins,
      excludes,
      bans,
    },
  };
}

function warnIgnored(detail: string,): void {
  getLogger().warn("ranking overrides ignored", { detail, },);
}

/**
 * Parse a stored value, degrading malformed JSON or invalid content to the
 * neutral document with a warning.
 * @param raw - `system_config` value, or undefined when never written
 */
export function decodeRankingOverrides(raw: string | null | undefined,): RankingOverrides {
  if (raw === null || raw === undefined || raw.trim() === "") { return EMPTY_RANKING_OVERRIDES; }
  const parsedJson = safeJsonParse<unknown>(raw,);
  if (!parsedJson.ok) {
    warnIgnored(`stored overrides are not JSON: ${parsedJson.error.message}`,);
    return EMPTY_RANKING_OVERRIDES;
  }

  const value = parsedJson.value;

  const parsed = parseRankingOverrides(value,);
  if (!parsed.ok) {
    warnIgnored(parsed.errors.join("; ",),);
    return EMPTY_RANKING_OVERRIDES;
  }

  return parsed.value;
}

let activeOverrides: RankingOverrides = EMPTY_RANKING_OVERRIDES;

/** The overrides currently in effect (empty until boot loads them). */
export function getRankingOverrides(): RankingOverrides {
  return activeOverrides;
}

/** Install overrides directly (boot load or admin write). */
export function setRankingOverrides(value: RankingOverrides,): void {
  activeOverrides = value;
}

/**
 * Read the stored overrides into the holder. A read failure leaves empty
 * overrides in effect: never a guessed pin.
 * @param db - typed database
 */
export async function loadRankingOverrides(db: Kysely<DB>,): Promise<RankingOverrides> {
  try {
    const value = decodeRankingOverrides(await getConfigValue(db, RANKING_OVERRIDES_CONFIG_KEY,),);
    activeOverrides = value;
    return value;
  } catch (error) {
    warnIgnored(`read failed: ${asError(error,).message}`,);
    activeOverrides = EMPTY_RANKING_OVERRIDES;
    return activeOverrides;
  }
}

/**
 * Persist validated overrides and refresh the holder.
 * @param db - typed database
 * @param value - already-validated document
 */
export async function saveRankingOverrides(db: Kysely<DB>, value: RankingOverrides,): Promise<void> {
  const serialized = safeJsonStringify(value,);
  if (!serialized.ok) { throw serialized.error; }
  await setConfig(
    db,
    RANKING_OVERRIDES_CONFIG_KEY,
    serialized.value,
    "Ranking source/metric kill switches, Auto pins, excludes and bans",
  );

  activeOverrides = value;
}
