// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Fit lookup for the admin providers surface — attaches cached llmfit
 * verdicts to provider-listed models.
 *
 * Identity is fuzzy by design: llmfit catalog names
 * (`llmfit:<name>|ctx…` subject keys) and provider model ids come from
 * different catalogs, so the match is a case-insensitive substring on
 * the model id. A miss degrades to `fit: null`, never to a wrong
 * number.
 *
 * ponytail: substring match; exact provider↔catalog identity map when
 * provider catalogs standardize on a shared model identity.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { jsonParseOr, } from "../utils";
import { parseExpiryMs, } from "../utils/date";
import { detectSystem, hardwareFingerprint, } from "./llmfit-fit";
import { latestRankings, } from "./rankings";

/** Fit verdict attached to one provider-listed model (null when unknown). */
export interface ModelFit {
  score: number;
  fitLevel: string | null;
  bestQuant: string | null;
  estimatedTps: number | null;
  confidence: string | null;
  fingerprint: string;
}

/**
 * Latest cached fit verdicts keyed by lowercase model id fragment.
 * @param db
 */
type FitRow = Awaited<ReturnType<typeof latestRankings>>[number];

// ponytail: detect once per process; restart on hardware change.
let detectedFingerprint: string | null = null;
function currentFingerprint(): string | null {
  if (detectedFingerprint) { return detectedFingerprint; }
  const system = detectSystem();
  detectedFingerprint = system ? hardwareFingerprint(system,) : null;
  return detectedFingerprint;
}

async function fitIndex(db: Kysely<DB>, fingerprint?: string,): Promise<Map<string, FitRow>> {
  const rows = await latestRankings(db, { scope: "instance", metric: "fit_score", },);
  const expected = fingerprint ?? currentFingerprint();
  const now = Date.now();
  const index = new Map<string, FitRow>();
  for (const row of rows) {
    if (expected === null || row.scope_key !== expected) { continue; }
    if (row.expires_at !== null) {
      const expiry = parseExpiryMs(row.expires_at,);
      if (expiry === null || expiry <= now) { continue; }
    }

    index.set(row.subject_key.toLowerCase(), row,);
  }

  return index;
}

/**
 * True when an llmfit subject key and a provider model id name the same model.
 * Empty strings never match: `"x".includes("")` is true, so a blank subject
 * would otherwise verdict every model and a blank id would match every row.
 * @param subject - lowercased subject key (`llmfit:<name>|ctx…`)
 * @param needle - lowercased provider model id
 */
function subjectMatches(subject: string, needle: string,): boolean {
  const leaf = subject.replace(/^llmfit:/, "",).split("|",)[0] ?? "";
  if (leaf === "" || needle === "") { return false; }
  return subject.includes(needle,) || needle.includes(leaf,);
}

/**
 * Attach fit verdicts to provider model ids.
 * @param db
 * @param modelIds - provider-listed model ids
 * @param fingerprint - expected hardware fingerprint; detected when omitted
 * @returns map from model id to verdict (null when no cached verdict matches)
 */
export async function fitForModels(
  db: Kysely<DB>,
  modelIds: string[],
  fingerprint?: string,
): Promise<Map<string, ModelFit | null>> {
  const index = await fitIndex(db, fingerprint,);
  const out = new Map<string, ModelFit | null>();
  for (const id of modelIds) {
    const needle = id.toLowerCase();
    let hit: FitRow | null = null;
    for (const [subject, row,] of index) {
      if (subjectMatches(subject, needle,)) {
        hit = row;
        break;
      }
    }

    if (!hit) {
      out.set(id, null,);
      continue;
    }

    const meta = jsonParseOr<Record<string, unknown>>(hit.meta, {},);

    out.set(id, {
      score: hit.value,
      fitLevel: typeof meta["fit_level"] === "string" ? meta["fit_level"] : null,
      bestQuant: typeof meta["best_quant"] === "string" ? meta["best_quant"] : null,
      estimatedTps: typeof meta["estimated_tps"] === "number" ? meta["estimated_tps"] : null,
      confidence: typeof meta["estimate_confidence"] === "string" ? meta["estimate_confidence"] : null,
      fingerprint: hit.scope_key,
    },);
  }

  return out;
}
