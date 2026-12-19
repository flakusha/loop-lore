// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { AuxCallOptions, AuxCallResult, } from "../../aux-pipeline/types";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import type { GenerationMessage, } from "../../generation/gen-types-options";
import {
  type AuxAnswerCall,
  buildAnswerEvalMessages,
  createAuxAnswerGenerator,
  scoreGoldenAnswerCases,
} from "./answer-eval";
import golden from "./golden/answer-cases.json";

describe("golden answer scoring", () => {
  test("builds a deterministic rag_context prompt", () => {
    const messages = buildAnswerEvalMessages("Where is the gate?", ["Gate one is north", "Gate two is south",],);
    expect(messages,).toHaveLength(2,);
    expect(messages[0]!.role,).toBe("system",);
    expect(messages[0]!.content,).toContain("<rag_context>",);
    expect(messages[0]!.content,).toContain("Gate one is north\n\nGate two is south",);
    expect(messages[1],).toEqual({ role: "user", content: "Where is the gate?", },);
  });

  test("scores the checked-in fixture with faithfulness and answer relevance", async () => {
    const scores = await scoreGoldenAnswerCases(golden.cases,);
    expect(scores,).toHaveLength(3,);

    expect(scores[0]!.id,).toBe("ga-001",);
    expect(scores[0]!.answer,).toBe(golden.cases[0]!.answer,);
    expect(scores[0]!.faithfulness,).toBe(1,);
    expect(scores[0]!.answerRelevance,).toBeCloseTo(0.6,);

    expect(scores[1]!.faithfulness,).toBe(1,);
    expect(scores[1]!.answerRelevance,).toBeCloseTo(0.8,);

    expect(scores[2]!.faithfulness,).toBe(0,);
    expect(scores[2]!.answerRelevance,).toBeCloseTo(0.2,);
  });

  test("AUX generator passes rag-ask messages and scores the generated answer", async () => {
    let taskSeen = "";
    let messagesSeen: GenerationMessage[] = [];
    let optsSeen: AuxCallOptions | undefined;
    const fakeCallAux: AuxAnswerCall = async (
      task: "rag-ask",
      _config: Config,
      _db: Kysely<DB>,
      messages: GenerationMessage[],
      opts?: AuxCallOptions,
    ): Promise<AuxCallResult> => {
      taskSeen = task;
      messagesSeen = messages;
      optsSeen = opts;
      return {
        content: "The old wardens sealed the tide gate after the flood.",
        model: "fake",
        provider: "fake",
        latencyMs: 1,
        promptTokens: 1,
        completionTokens: 1,
      };
    };

    const generator = createAuxAnswerGenerator(fakeCallAux, {} as Config, {} as Kysely<DB>,);
    const [score,] = await scoreGoldenAnswerCases([golden.cases[1]!,], generator,);
    expect(taskSeen,).toBe("rag-ask",);
    expect(optsSeen?.maxTokens,).toBe(300,);
    expect(messagesSeen,).toHaveLength(2,);
    expect(messagesSeen[0]!.role,).toBe("system",);
    expect(messagesSeen[0]!.content,).toContain(golden.cases[1]!.contexts[0]!,);
    expect(messagesSeen[1]!.content,).toBe(golden.cases[1]!.question,);

    expect(score!.answer,).toBe("The old wardens sealed the tide gate after the flood.",);
    expect(score!.faithfulness,).toBe(1,);
    expect(score!.answerRelevance,).toBeCloseTo(0.8,);
  });

  test("AUX generator failure scores zero instead of throwing", async () => {
    const nullCallAux: AuxAnswerCall = () => Promise.resolve(null,);
    const generator = createAuxAnswerGenerator(nullCallAux, {} as Config, {} as Kysely<DB>,);
    const [score,] = await scoreGoldenAnswerCases([golden.cases[0]!,], generator,);
    expect(score!.answer,).toBeNull();
    expect(score!.faithfulness,).toBe(0,);
    expect(score!.answerRelevance,).toBe(0,);
  });
});
