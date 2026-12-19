// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Known-answer harness fixtures for RAG retrieval evaluation.
 *
 * The question set outlives every later retrieval decision, so it lives as
 * plain JSONL next to the other golden suites: `chunks.jsonl` holds the
 * retrievable passages and `questions.jsonl` holds hand-written questions
 * whose `expectedChunkIds` must win. Loading converts them into the shared
 * {@link GoldenSuite} so the existing eval runner scores them unchanged.
 */
import { readFileSync, } from "node:fs";
import { join, } from "node:path";
import { safeJsonParse, } from "../../utils";
import type { GoldenSuite, } from "./golden/types";

/** One retrievable passage in the fixture corpus. */
export interface KnownAnswerChunk {
  id: string;
  /** Document the chunk belongs to; golden queries expect document ids. */
  documentId: string;
  text: string;
}

/** One hand-written question with its known answer chunk(s). */
export interface KnownAnswerQuestion {
  id: string;
  query: string;
  expectedChunkIds: string[];
  tags?: string[];
  notes?: string;
}

/** Parsed fixture pair. */
export interface KnownAnswerFixtures {
  chunks: KnownAnswerChunk[];
  questions: KnownAnswerQuestion[];
}

/**
 * Parse JSONL, skipping blank lines.
 * @param text - raw file contents
 * @param source - label used in error messages
 * @returns parsed records in file order
 * @throws {Error} naming the 1-based line when a record is not valid JSON
 */
export function parseJsonl<T,>(text: string, source = "jsonl",): T[] {
  const records: T[] = [];
  const lines = text.split("\n",);
  for (const [index, raw,] of lines.entries()) {
    const line = raw.trim();
    if (line === "") { continue; }
    const parsed = safeJsonParse<T>(line,);
    if (!parsed.ok) {
      throw new Error(`${source}:${index + 1}: invalid JSON (${parsed.error.message})`,);
    }

    records.push(parsed.value,);
  }

  return records;
}

/**
 * Load the bundled known-answer fixtures.
 * @param dir - fixture directory (defaults to `golden/known-answer` beside this module)
 * @returns parsed chunks and questions
 */
export function loadKnownAnswerFixtures(
  dir = join(import.meta.dir, "golden", "known-answer",),
): KnownAnswerFixtures {
  const chunks = parseJsonl<KnownAnswerChunk>(
    readFileSync(join(dir, "chunks.jsonl",), "utf8",),
    "chunks.jsonl",
  );

  const questions = parseJsonl<KnownAnswerQuestion>(
    readFileSync(join(dir, "questions.jsonl",), "utf8",),
    "questions.jsonl",
  );

  return { chunks, questions, };
}

/**
 * Convert known-answer fixtures into the shared golden-suite shape.
 * @param fixtures - chunks and questions
 * @param name - suite name recorded on the result
 * @returns suite scored by `runSuite`
 * @throws {Error} when a question references a chunk that is not in the corpus
 */
export function toGoldenSuite(fixtures: KnownAnswerFixtures, name = "known-answer",): GoldenSuite {
  const documentByChunk = new Map(fixtures.chunks.map((chunk,) => [chunk.id, chunk.documentId,] as const),);

  return {
    name,
    queries: fixtures.questions.map((question,) => {
      const expectedDocIds: string[] = [];
      for (const chunkId of question.expectedChunkIds) {
        const documentId = documentByChunk.get(chunkId,);
        if (documentId === undefined) {
          throw new Error(`${question.id}: unknown chunk ${chunkId}`,);
        }

        if (!expectedDocIds.includes(documentId,)) { expectedDocIds.push(documentId,); }
      }

      return {
        id: question.id,
        query: question.query,
        expectedDocIds,
        expectedChunkIds: question.expectedChunkIds,
        tags: question.tags ?? [],
        ...(question.notes !== undefined ? { notes: question.notes, } : {}),
      };
    },),
  };
}
