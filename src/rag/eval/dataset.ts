// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RAG eval dataset: JSONL rows carrying query, expected source ids and
 * provenance.
 *
 * Provenance is part of the contract (RD-7): rows without a `provenance`
 * block are `synthetic` placeholders, operator-authored seed pairs carry
 * `origin: "operator"`, and pairs labelled with another `project` stay
 * advisory (RD-9). Operator pairs land in `operator-questions.jsonl` next to
 * the bundled known-answer fixtures; until then the dataset is synthetic.
 */
import { existsSync, readFileSync, } from "node:fs";
import { join, } from "node:path";
import { loadKnownAnswerFixtures, parseJsonl, toGoldenSuite, } from "./known-answer";

/** Project whose operator pairs count toward the hard-gate promotion. */
export const EVAL_PROJECT = "loop-lore";

/** Where a dataset row came from. */
export type PairOrigin = "synthetic" | "operator" | "cross-project";

/** Row-level provenance; every field is optional so plain JSONL stays valid. */
export interface EvalProvenance {
  /** Who authored the pair. Absent means synthetic placeholder. */
  origin?: "synthetic" | "operator";
  /** Owning project; anything but EVAL_PROJECT is cross-project (advisory). */
  project?: string;
  /** Free-form note recorded with the row, never scored. */
  note?: string;
}

/** One JSONL eval row: query, expected source ids and provenance. */
export interface EvalQuery {
  id: string;
  query: string;
  /** Source ids (document ids) that must win for this query. Empty = unanswerable. */
  expectedDocIds: string[];
  /** Optional graded relevance for nDCG; defaults to 1 for every expected id. */
  relevanceGrades?: Record<string, number>;
  /** Ids cited by a recorded answer; enables citation-validity scoring. */
  citations?: string[];
  provenance?: EvalProvenance;
}

/** Loaded dataset, named after the golden suite it extends. */
export interface EvalDataset {
  name: string;
  queries: EvalQuery[];
}

/** Per-origin row counts; `promotable` is what the hard-gate switch reads. */
export interface PairCounts {
  synthetic: number;
  operator: number;
  crossProject: number;
  promotable: number;
}

/**
 * Classify one row. A foreign `project` label wins so cross-project rows
 * never count toward promotion.
 * @param query - dataset row
 * @returns origin bucket
 */
export function resolveOrigin(query: EvalQuery,): PairOrigin {
  const project = query.provenance?.project;
  if (project !== undefined && project !== EVAL_PROJECT) { return "cross-project"; }
  return query.provenance?.origin ?? "synthetic";
}

/**
 * Count rows per origin.
 * @param queries - dataset rows
 * @returns counts; `promotable` = operator rows from this project
 */
export function countPairs(queries: readonly EvalQuery[],): PairCounts {
  const counts: PairCounts = { synthetic: 0, operator: 0, crossProject: 0, promotable: 0, };
  for (const query of queries) {
    const origin = resolveOrigin(query,);
    if (origin === "cross-project") {
      counts.crossProject++;
    } else if (origin === "operator") {
      counts.operator++;
      counts.promotable++;
    } else {
      counts.synthetic++;
    }
  }

  return counts;
}

/**
 * Validate one parsed row at the file boundary.
 * @throws {Error} when the row is missing an id, a query or expectedDocIds
 */
function assertQuery(row: EvalQuery, source: string,): void {
  if (typeof row.id !== "string" || row.id === "") {
    throw new Error(`${source}: row needs a non-empty id`,);
  }

  if (typeof row.query !== "string" || row.query.trim() === "") {
    throw new Error(`${source}: ${row.id}: query must be a non-empty string`,);
  }

  if (!Array.isArray(row.expectedDocIds,)) {
    throw new Error(`${source}: ${row.id}: expectedDocIds must be an array`,);
  }
}

/**
 * Load the eval dataset: bundled known-answer questions (synthetic) plus
 * `operator-questions.jsonl` when the operator has seed pairs to drop in.
 * @param dir - fixture directory
 * @returns named dataset with provenance resolved per row
 * @throws {Error} when a JSONL line is malformed or a row fails validation
 */
export function loadEvalDataset(
  dir = join(import.meta.dir, "golden", "known-answer",),
): EvalDataset {
  const suite = toGoldenSuite(loadKnownAnswerFixtures(dir,),);
  const queries: EvalQuery[] = suite.queries.map((query,) => ({
    id: query.id,
    query: query.query,
    expectedDocIds: query.expectedDocIds,
    ...(query.relevanceGrades !== undefined ? { relevanceGrades: query.relevanceGrades, } : {}),
    provenance: {
      origin: "synthetic",
      note: "agent-authored placeholder; operator seed pairs pending (RD-7/P6)",
    },
  }));

  const operatorPath = join(dir, "operator-questions.jsonl",);
  if (existsSync(operatorPath,)) {
    const rows = parseJsonl<EvalQuery>(readFileSync(operatorPath, "utf8",), "operator-questions.jsonl",);
    for (const row of rows) {
      assertQuery(row, "operator-questions.jsonl",);
      queries.push({ ...row, provenance: { origin: "operator", ...(row.provenance ?? {}), }, },);
    }
  }

  return { name: suite.name, queries, };
}
