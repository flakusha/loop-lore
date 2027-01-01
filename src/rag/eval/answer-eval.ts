// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Golden-case answer scoring with an optional AUX answer-generation hook.
 *
 * The pure score path (no generator) grades checked-in question/answer/context
 * fixtures. The AUX hook accepts a `callAux`-compatible function so tests can
 * inject a deterministic double while production callers pass the shared
 * `callAux` runner with the `rag-ask` task.
 */
import type { Kysely, } from "kysely";
import type { AuxCallOptions, AuxCallResult, } from "../../aux-pipeline/types";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import type { GenerationMessage, } from "../../generation/gen-types-options";
import { answerRelevance, faithfulness, } from "./metrics";

export interface GoldenAnswerCase {
  id: string;
  question: string;
  answer?: string;
  contexts: string[];
}

export interface AnswerCaseScore {
  id: string;
  answer: string | null;
  faithfulness: number;
  answerRelevance: number;
}

export type AuxAnswerFn = (messages: GenerationMessage[],) => Promise<string | null>;

export interface AuxAnswerCall {
  (
    task: "rag-ask",
    config: Config,
    db: Kysely<DB>,
    messages: GenerationMessage[],
    opts?: AuxCallOptions,
  ): Promise<AuxCallResult | null>;
}

/**
 * Build the deterministic RAG prompt for one golden question + contexts.
 * @param question - golden question
 * @param contexts - context strings supplied to the answer
 * @returns system + user messages
 */
export function buildAnswerEvalMessages(
  question: string,
  contexts: readonly string[],
): GenerationMessage[] {
  return [
    {
      role: "system",
      content: `Answer the question using only the provided context.\n\nContext:\n<rag_context>\n${
        contexts.join("\n\n",)
      }\n</rag_context>`,
    },
    { role: "user", content: question, },
  ];
}

/**
 * Adapt a `callAux`-compatible function into an answer generator for golden cases.
 * @param callAux - shared AUX runner (or deterministic test double)
 * @param config - app config
 * @param db - database handle
 * @returns generator that returns null when AUX has no answer
 */
export function createAuxAnswerGenerator(
  callAux: AuxAnswerCall,
  config: Config,
  db: Kysely<DB>,
): AuxAnswerFn {
  return async (messages,) => {
    const result = await callAux("rag-ask", config, db, messages, { maxTokens: 300, },);
    return result?.content ?? null;
  };
}

/**
 * Score golden answer cases with faithfulness and answer relevance.
 * @param cases - question/answer/context fixtures
 * @param generate - optional AUX generator; when omitted, uses each case's answer
 * @returns per-case scores in input order
 */
export async function scoreGoldenAnswerCases(
  cases: readonly GoldenAnswerCase[],
  generate?: AuxAnswerFn,
): Promise<AnswerCaseScore[]> {
  const scores: AnswerCaseScore[] = [];
  for (const item of cases) {
    const answer = generate
      ? await generate(buildAnswerEvalMessages(item.question, item.contexts,),)
      : item.answer ?? null;

    const text = answer ?? "";
    scores.push({
      id: item.id,
      answer,
      faithfulness: faithfulness(text, item.contexts,),
      answerRelevance: answerRelevance(text, item.question,),
    },);
  }

  return scores;
}
