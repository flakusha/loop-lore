// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Trivia Routes — POST /api/v1/trivia/start, POST /api/v1/trivia/answer, GET /api/v1/trivia/categories
 */

import type { PluginCaller, } from "../../../../src/plugins/types";
import { HttpStatus, jsonError, jsonResponse, } from "../../../../src/routes/http-utils";
import { readJsonBody, } from "../../validation";
import { answerQuestion, getCategories, getCurrentQuestion, startSession, } from "./engine";
import { parseAnswerBody, parseStartBody, } from "./schema";
import type { TriviaStartInput, } from "./schema";
import { TRIVIA_DIFFICULTIES, } from "./types";
import type { TriviaAnswerResult, TriviaQuestion, TriviaSession, } from "./types";

/**
 * Validate an answer index against the question on screen.
 *
 * @returns The error message for an unanswerable index, null when the index is fine.
 */
function validateAnswerIndex(
  answerIndex: number,
  question: Omit<TriviaQuestion, "correctIndex"> | null,
): string | null {
  if (!Number.isInteger(answerIndex,)) return "answerIndex must be an integer";
  if (question && (answerIndex < 0 || answerIndex >= question.options.length)) {
    return `answerIndex must be between 0 and ${question.options.length - 1}`;
  }

  return null;
}

// In-memory session store (per-process, no persistence — game sessions are ephemeral)
const sessions = new Map<string, TriviaSession>();
// Who started each session: a session id alone must not let any other
// authenticated caller answer or finish someone else's game.
const sessionOwners = new Map<string, string>();

const MAX_SESSIONS = 100;
/** Cleanup stale sessions */
function gcSessions(): void {
  // Simple LRU — drop oldest when over limit
  if (sessions.size > MAX_SESSIONS) {
    const oldest = sessions.keys().next().value;
    if (oldest) {
      sessions.delete(oldest,);
      sessionOwners.delete(oldest,);
    }
  }
}

/** Whether `ownerId` may act on `sessionId` (unowned sessions stay open). */
function mayUseSession(sessionId: string, ownerId?: string,): boolean {
  const owner = sessionOwners.get(sessionId,);
  return owner === undefined || owner === ownerId;
}

/** Outcome of the shared session-start path (route + tool). */
export type SessionStartResult =
  | { ok: true; session: TriviaSession; current: ReturnType<typeof getCurrentQuestion> }
  | { ok: false; status: number; error: string };

/**
 * Start a session through the shared store, recording `ownerId` as its owner.
 *
 * @param input   Parsed start input.
 * @param ownerId Identity of the caller that started the session (undefined keeps it open).
 */
export function startOwnedSession(input: TriviaStartInput, ownerId?: string,): SessionStartResult {
  try {
    gcSessions();
    const session = startSession(input.category, input.difficulty, input.questionCount,);
    sessions.set(session.id, session,);
    if (ownerId) sessionOwners.set(session.id, ownerId,);
    return { ok: true, session, current: getCurrentQuestion(session,), };
  } catch (error) {
    return { ok: false, status: 400, error: (error as Error).message, };
  }
}

/** Outcome of the shared session-answer path (route + tool). */
export type SessionAnswerResult = {
  ok: true;
  result: TriviaAnswerResult;
  session: TriviaSession;
  nextQuestion: ReturnType<typeof getCurrentQuestion>;
} | { ok: false; status: number; error: string };

/**
 * Answer the current question of a stored session through the shared store.
 *
 * @param sessionId   Id of a session previously returned by {@link startOwnedSession}.
 * @param answerIndex 0-based index of the chosen answer.
 * @param ownerId     Identity of the caller; must match the session owner when owned.
 */
export function answerOwnedSession(sessionId: string, answerIndex: number, ownerId?: string,): SessionAnswerResult {
  const session = sessions.get(sessionId,);
  // Same 404 for unknown and foreign sessions: do not reveal that the id exists.
  if (!session || !mayUseSession(sessionId, ownerId,)) {
    return { ok: false, status: 404, error: "Session not found or expired", };
  }

  const indexError = validateAnswerIndex(answerIndex, getCurrentQuestion(session,),);
  if (indexError) {
    return { ok: false, status: 400, error: indexError, };
  }

  try {
    const result = answerQuestion(session, answerIndex,);
    const nextQuestion = getCurrentQuestion(session,);

    if (session.finished) {
      sessions.delete(session.id,);
      sessionOwners.delete(session.id,);
    }

    return { ok: true, result, session, nextQuestion, };
  } catch (error) {
    return { ok: false, status: 400, error: (error as Error).message, };
  }
}

/**
 * Handle POST /api/v1/trivia/start
 *
 * Body: { category?, difficulty?, questionCount? }
 */
export async function handleStart(request: Request, caller?: PluginCaller,): Promise<Response | null> {
  const url = new URL(request.url,);
  if (url.pathname !== "/api/v1/trivia/start" || request.method !== "POST") return null;

  const body = await readJsonBody(request,);
  if (!body.ok) {
    return jsonError(body.error, HttpStatus.BadRequest,);
  }

  const input = parseStartBody(body.value,);
  if (!input.ok) {
    return jsonError(input.error, HttpStatus.BadRequest,);
  }

  const started = startOwnedSession(input.value, caller?.userId,);
  if (!started.ok) {
    return jsonError(started.error, started.status,);
  }

  return jsonResponse({
    sessionId: started.session.id,
    totalQuestions: started.session.totalQuestions,
    currentQuestion: started.current,
    score: 0,
    streak: 0,
  },);
}

/**
 * Handle POST /api/v1/trivia/answer
 *
 * Body: { sessionId: string, answerIndex: number }
 */
export async function handleAnswer(request: Request, caller?: PluginCaller,): Promise<Response | null> {
  const url = new URL(request.url,);
  if (url.pathname !== "/api/v1/trivia/answer" || request.method !== "POST") return null;

  const body = await readJsonBody(request,);
  if (!body.ok) {
    return jsonError(body.error, HttpStatus.BadRequest,);
  }

  const input = parseAnswerBody(body.value,);
  if (!input.ok) {
    return jsonError(input.error, HttpStatus.BadRequest,);
  }

  const answered = answerOwnedSession(input.value.sessionId, input.value.answerIndex, caller?.userId,);
  if (!answered.ok) {
    return jsonError(answered.error, answered.status,);
  }

  return jsonResponse({
    result: answered.result,
    score: answered.session.score,
    streak: answered.session.streak,
    bestStreak: answered.session.bestStreak,
    questionsRemaining: answered.session.totalQuestions - answered.session.currentIndex,
    finished: answered.session.finished,
    nextQuestion: answered.nextQuestion,
  },);
}

/**
 * Handle GET /api/v1/trivia/categories
 */
export async function handleCategories(request: Request,): Promise<Response | null> {
  const url = new URL(request.url,);
  if (url.pathname !== "/api/v1/trivia/categories" || request.method !== "GET") return null;

  return jsonResponse({ categories: getCategories(), difficulties: [...TRIVIA_DIFFICULTIES,], },);
}
