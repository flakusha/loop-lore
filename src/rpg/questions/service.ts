// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RPG chat questions service.
 *
 * Persistence + answer orchestration for question-based gameplay
 * (TASK-029). Answering an open question records the chosen option on the
 * row and appends a `system` message to the chat so the choice is visible
 * in the transcript.
 */

import type { InsertObject, Kysely, Selectable, } from "kysely";
import {
  RpgQuestionInputKind,
  RpgQuestionStatus,
  RpgQuestionType,
} from "../../db/enums-story";
import type { DB, } from "../../db/schema";
import { withTransaction, } from "../../db/transaction";
import { safeJsonStringify, uid, } from "../../utils";
import { toDate, } from "../../utils/date";
import { getRpgLog, parseJsonField, } from "../shared/rpg-service-utils";
import { applyQuestionEffects, } from "./effects";
import { applyLevelUpAnswer, } from "./level-up";
import type {
  AnswerQuestionPayload,
  AnswerQuestionResult,
  CreateQuestionInput,
  QuestionEffect,
  RpgQuestion,
  RpgQuestionOption,
} from "./types";
import { QuestionError, } from "./types";
import { assertValidEffect, resolveAnswer, } from "./validation";

/** */
function getLog() {
  return getRpgLog("questions",);
}

/**
 * Map a `rpg_questions` row to its camelCase projection.
 * @param row
 * @returns The projected question.
 */
function rowToQuestion(row: Selectable<DB["rpg_questions"]>,): RpgQuestion {
  return {
    id: row.id,
    chatId: row.chat_id,
    actorId: row.actor_id,
    type: row.type as RpgQuestionType,
    prompt: row.prompt,
    options: parseJsonField<RpgQuestionOption[]>(row.options, [],),
    inputKind: row.input_kind as RpgQuestionInputKind,
    answerValue: row.answer_value,
    minValue: row.min_value,
    maxValue: row.max_value,
    effect: parseJsonField<QuestionEffect>(row.effect, {},),
    timeLimit: row.time_limit,
    requiredChoice: row.required_choice,
    status: row.status as unknown as RpgQuestionStatus,
    selectedOptionId: row.selected_option_id,
    createdAt: row.created_at,
    answeredAt: row.answered_at,
  };
}

/**
 * Expiry rule shared by listing and answering: a row with a `time_limit`
 * expires once `created_at + time_limit` seconds is at or before `now`.
 * @param row
 * @param row.created_at
 * @param row.time_limit
 * @param now
 * @returns {boolean}
 */
function isQuestionExpired(
  row: Pick<Selectable<DB["rpg_questions"]>, "created_at" | "time_limit">,
  now: Date,
): boolean {
  if (row.time_limit === null) { return false; }
  // eslint-disable-next-line no-restricted-syntax -- epoch-ms arithmetic is allowed; toDate() cannot add durations
  const expiresAt = new Date(toDate(row.created_at,).getTime() + row.time_limit * 1000,);
  return expiresAt <= now;
}

/**
 * Validate create input: prompt and options must be well-formed with unique
 * non-empty option ids; numeric bounds must not be inverted and the effect
 * payload must match its documented shape.
 * @param input
 * @throws {QuestionError} `invalid_input` when prompt/options/bounds/effect
 *   are malformed.
 */
function assertValidInput(input: CreateQuestionInput,): void {
  if (!input.prompt.trim()) {
    throw new QuestionError("Question prompt must not be empty", "invalid_input",);
  }

  if (!Array.isArray(input.options,) || input.options.length === 0) {
    throw new QuestionError("Question requires at least one option", "invalid_input",);
  }

  const ids = new Set<string>();
  for (const option of input.options) {
    if (!option.id.trim() || !option.text.trim()) {
      throw new QuestionError("Option id and text must not be empty", "invalid_input",);
    }

    if (ids.has(option.id,)) {
      throw new QuestionError(`Duplicate option id: ${option.id}`, "invalid_input",);
    }

    ids.add(option.id,);
  }

  const inputKind = input.inputKind ?? RpgQuestionInputKind.Choice;
  if (
    inputKind === RpgQuestionInputKind.Numeric &&
    input.minValue !== null && input.minValue !== undefined &&
    input.maxValue !== null && input.maxValue !== undefined &&
    input.minValue > input.maxValue
  ) {
    throw new QuestionError("Numeric minValue must not exceed maxValue", "invalid_input",);
  }

  assertValidEffect(input.effect ?? {},);
}

/**
 * Create a question attached to a chat.
 * @param db - Database handle.
 * @param input - Question payload; options are stored as a JSON array.
 * @returns The created question.
 * @throws {QuestionError} `invalid_input` when prompt/options are malformed.
 */
export async function createQuestion(
  db: Kysely<DB>,
  input: CreateQuestionInput,
): Promise<RpgQuestion> {
  assertValidInput(input,);

  const id = uid();
  const serialized = safeJsonStringify(input.options,);
  if (!serialized.ok) {
    throw new QuestionError("Question options must be serializable", "invalid_input",);
  }

  const effectJson = safeJsonStringify(input.effect ?? {},);
  if (!effectJson.ok) {
    throw new QuestionError("Question effect must be serializable", "invalid_input",);
  }

  const row: InsertObject<DB, "rpg_questions"> = {
    id,
    chat_id: input.chatId,
    actor_id: input.actorId,
    type: input.type,
    prompt: input.prompt,
    options: serialized.value,
    input_kind: input.inputKind ?? RpgQuestionInputKind.Choice,
    min_value: input.minValue ?? null,
    max_value: input.maxValue ?? null,
    effect: effectJson.value,
    time_limit: input.timeLimit ?? null,
    required_choice: input.requiredChoice ?? 1,
  };

  await db.insertInto("rpg_questions",).values(row,).execute();

  getLog().info("Question created", { id, chatId: input.chatId, type: input.type, },);
  const created = await db.selectFrom("rpg_questions",).selectAll()
    .where("id", "=", id,).executeTakeFirst();

  return rowToQuestion(created!,);
}

/**
 * List a chat's open questions, oldest first.
 * @param db - Database handle.
 * @param chatId - Chat to list questions for.
 * @param now - Clock used for expiry (defaults to the current time).
 * @returns Open, unexpired questions for the chat.
 */
export async function getOpenQuestions(
  db: Kysely<DB>,
  chatId: string,
  now: Date = new Date(),
): Promise<RpgQuestion[]> {
  const rows = await db.selectFrom("rpg_questions",).selectAll()
    .where("chat_id", "=", chatId,)
    .where("status", "=", RpgQuestionStatus.Open,)
    .orderBy("created_at", "asc",)
    .execute();

  return rows.filter((row,) => !isQuestionExpired(row, now,)).map(rowToQuestion,);
}

/**
 * Answer an open question.
 *
 * Validates the payload against the question's `input_kind` (choice:
 * `optionId` must match an option; free_text: non-empty string of at most
 * 2000 characters; numeric: finite number within the stored
 * `min_value`/`max_value` bounds), marks the question `answered`, applies the
 * question's `effect` best-effort, and appends a `system` message describing
 * the answer and any applied effects to the chat.
 * @param db - Database handle.
 * @param questionId - Question to answer.
 * @param answer - `optionId` for choice questions, `value` for free_text/numeric.
 * @param answeredBy - Actor id of the answering participant (message author, item grantee).
 * @returns The answered question plus the labels of applied effects.
 * @throws {QuestionError} `not_found` when the question does not exist,
 *   `not_open` when it is already answered or expired, `invalid_input` when
 *   the payload shape is wrong, `invalid_option` when the option id does not
 *   match the question's options, `invalid_value` when a numeric value is
 *   not parseable or outside the configured bounds.
 */
export async function answerQuestion(
  db: Kysely<DB>,
  questionId: string,
  answer: AnswerQuestionPayload,
  answeredBy: string,
): Promise<AnswerQuestionResult> {
  const row = await db.selectFrom("rpg_questions",).selectAll()
    .where("id", "=", questionId,)
    .executeTakeFirst();

  if (!row) {
    throw new QuestionError(`Question not found: ${questionId}`, "not_found",);
  }

  if (row.status !== RpgQuestionStatus.Open) {
    throw new QuestionError(`Question ${questionId} is not open`, "not_open",);
  }

  if (isQuestionExpired(row, new Date(),)) {
    throw new QuestionError(`Question ${questionId} has expired`, "not_open",);
  }

  const options = parseJsonField<RpgQuestionOption[]>(row.options, [],);
  const resolved = resolveAnswer(row, options, answer, questionId,);

  const answeredAt = new Date().toISOString();
  // Claim + effects + transcript message are one atomic unit: the status
  // flip is conditional on `open` (a concurrent answer touches 0 rows and
  // throws), and the effects fan-out plus the system message run inside
  // the same transaction so a mid-sequence failure leaves no answered-
  // without-effects (or effects-without-transcript) state.
  // (BUG-service-layer-multi-query-mutations-run-without-transactions).
  const { effectsApplied, } = await withTransaction(db, async (trx,) => {
    const result = await trx.updateTable("rpg_questions",)
      .set({
        status: RpgQuestionStatus.Answered,
        selected_option_id: resolved.selectedOptionId,
        answer_value: resolved.answerValue,
        answered_at: answeredAt,
      },)
      .where("id", "=", questionId,)
      .where("status", "=", RpgQuestionStatus.Open,)
      .executeTakeFirst();

    if (Number(result.numUpdatedRows ?? 0,) === 0) {
      throw new QuestionError(`Question ${questionId} is no longer open`, "not_open",);
    }

    const effect = parseJsonField<QuestionEffect>(row.effect, {},);
    const { effectsApplied, messageParts, } = await applyQuestionEffects(
      trx,
      row.chat_id,
      answeredBy,
      effect,
    );

    if (row.type === RpgQuestionType.LevelUp && resolved.selectedOptionId !== null) {
      await applyLevelUpAnswer(trx, questionId, answeredBy, resolved.selectedOptionId, effectsApplied, messageParts,);
    }

    const content = ["Answer recorded: " + resolved.display, ...messageParts,].join(" — ",);
    await trx.insertInto("messages",).values({
      id: uid(),
      chat_id: row.chat_id,
      actor_id: answeredBy,
      role: "system",
      content,
    },).execute();

    return { effectsApplied, };
  },);

  getLog().info("Question answered", {
    id: questionId,
    chatId: row.chat_id,
    inputKind: row.input_kind,
    effectsApplied,
  },);

  return {
    ...rowToQuestion(row,),
    status: RpgQuestionStatus.Answered,
    selectedOptionId: resolved.selectedOptionId,
    answerValue: resolved.answerValue,
    answeredAt,
    effectsApplied,
  };
}
