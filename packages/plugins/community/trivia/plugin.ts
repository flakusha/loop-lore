// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Trivia Plugin — Community plugin for trivia mini-games
 *
 * Registers quiz gameplay with categories, difficulty levels, streak bonuses.
 * Stateful sessions via in-memory store (ephemeral, no DB).
 *
 * License: Apache-2.0 OR MIT
 */

import type { PluginManifest, ToolExecutionContext } from "../../../../src/plugins/types";
import {
  answerOwnedSession,
  handleAnswer,
  handleCategories,
  handleStart,
  startOwnedSession,
} from "./routes";
import { parseAnswerBody, parseStartBody } from "./schema";
import { getCategories } from "./engine";
import { TRIVIA_CATEGORIES, TRIVIA_DIFFICULTIES } from "./types";

export const plugin: PluginManifest = {
  name: "trivia",
  version: "1.0.0",
  description: "Trivia mini-game with categories, difficulty levels, and streak bonuses",
  author: "loop-lore team",
  license: "Apache-2.0 OR MIT",

  async onLoad(context) {
    // Register API routes
    context.registerApiRoute({
      method: "POST",
      path: "/api/v1/trivia/start",
      handler: handleStart,
      description: "Start a trivia session",
      requiresAuth: true,
    });

    context.registerApiRoute({
      method: "POST",
      path: "/api/v1/trivia/answer",
      handler: handleAnswer,
      description: "Answer a trivia question",
      requiresAuth: true,
    });

    context.registerApiRoute({
      method: "GET",
      path: "/api/v1/trivia/categories",
      handler: handleCategories,
      description: "List trivia categories and difficulties",
      requiresAuth: true,
    });

    // Register AI tool for chat-based trivia
    context.registerTool({
      name: "play_trivia",
      description: "Play a trivia quiz. Start a session, then answer questions one by one.",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["start", "answer", "categories"],
            description: "start = new quiz, answer = answer current question, categories = list options",
          },
          category: {
            type: "string",
            enum: [...TRIVIA_CATEGORIES],
            description: "Question category (for start)",
          },
          difficulty: {
            type: "string",
            enum: [...TRIVIA_DIFFICULTIES],
            description: "Difficulty level (for start)",
          },
          answerIndex: {
            type: "number",
            description: "0-based index of chosen answer (for answer)",
          },
          sessionId: {
            type: "string",
            description: "Session id returned by a previous start (for answer)",
          },
        },
        required: ["action"],
      },
      handler: async (params, ctx) => {
        const action = params.action as string;
        const ownerId = (ctx as ToolExecutionContext | undefined)?.actorId;

        if (action === "categories") {
          const cats = getCategories().map((c) => `${c.id} — ${c.name}`);
          return {
            content: `Categories: ${cats.join(", ")}. Difficulties: ${TRIVIA_DIFFICULTIES.join(", ")}.`,
          };
        }

        if (action === "start") {
          const input = parseStartBody({
            category: params.category,
            difficulty: params.difficulty,
          });
          if (!input.ok) {
            return {
              content: input.error,
              isError: true,
            };
          }
          const started = startOwnedSession(input.value, ownerId);
          if (!started.ok) return { content: `Error: ${started.error}`, isError: true };
          const { session, current } = started;
          if (!current) return { content: "Failed to generate questions.", isError: true };

          const opts = current.options.map((o, i) => `[${i}] ${o}`).join(", ");
          return {
            content: `Trivia time! (${current.category}, ${current.difficulty}) Q1/${session.totalQuestions}: ${current.question}\n${opts}`,
            metadata: { sessionId: session.id },
          };
        }

        if (action === "answer") {
          const missing = (["sessionId", "answerIndex"] as const).filter((f) => params[f] === undefined);
          if (missing.length > 0) {
            return {
              content: "answer requires: sessionId (from a previous start) and answerIndex (0-based index of the chosen answer).",
              isError: true,
            };
          }
          const input = parseAnswerBody({
            sessionId: params.sessionId,
            answerIndex: params.answerIndex,
          });
          if (!input.ok) {
            return {
              content: input.error,
              isError: true,
            };
          }
          const answered = answerOwnedSession(input.value.sessionId, input.value.answerIndex, ownerId);
          if (!answered.ok) return { content: `Error: ${answered.error}`, isError: true };

          const { result, session, nextQuestion } = answered;
          const lines = [
            result.correct ? `Correct! +${result.points} points.` : `Wrong — the answer was: ${result.correctAnswer}.`,
            result.explanation,
            `Score: ${session.score} (streak ${session.streak}, best ${session.bestStreak}).`,
          ];
          if (session.finished) {
            lines.push(`Quiz finished! Final score: ${session.score}.`);
          } else if (nextQuestion) {
            const opts = nextQuestion.options.map((o, i) => `[${i}] ${o}`).join(", ");
            lines.push(
              `Q${session.currentIndex + 1}/${session.totalQuestions} (${nextQuestion.category}, ${nextQuestion.difficulty}): ${nextQuestion.question}\n${opts}`,
            );
          }
          return { content: lines.filter(Boolean).join("\n") };
        }

        return { content: 'Unknown action. Use "start", "answer", or "categories".', isError: true };
      },
    });

    // Register agent role
    context.registerAgentRole({
      id: "trivia-host",
      name: "Trivia Host",
      description: "Hosts trivia quiz games for players",
      systemPrompt:
        "You are a charismatic trivia host. When a player wants to play trivia, use the play_trivia tool. " +
        "Read questions dramatically, celebrate correct answers, and console wrong ones. " +
        "Share fun facts from explanations. Keep the energy high!",
      tools: ["play_trivia"],
    });

    context.logger.info("Trivia routes, tools, and host role registered", { plugin: "trivia", });
  },
};