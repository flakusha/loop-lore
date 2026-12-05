// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * VN Question Cards
 *
 * Renders the Q&A question cards a VN scene surfaces and records the player's
 * answer. Mirrors ./choice-cards.ts: same module state, same apiFetch/jsonBody
 * seam, same "side effects never lose the recorded answer" discipline.
 */
import { safeResponseJson, } from "../../utils";
import { apiFetch, } from "../alpine/htmx";
import { t, } from "../alpine/i18n";
import { jsonBody, } from "../alpine/json";
import { setQuestionPending, } from "./pending-decision";
import { renderQuestionCards, } from "./question-cards-render";

const LOCATION_CHANGED_EVENT = "chat:location-changed";

/** */
export interface VnQuestionOption {
  id: string;
  text: string;
  emotion_modifier: number;
  relationship_modifier: number;
  next_scene_id: string | null;
  consequence: Record<string, unknown> | null;
  /**
   * Where the option came from: "custom" marks a player-typed answer the
   * server persisted as a synthesized option (mirrors the backend type in
   * chat/service/vn-questions-types.ts). Absent = LLM-generated.
   */
  provenance?: "custom" | "generated";
}

/** */
export interface VnQuestion {
  id: string;
  chat_id: string;
  scene_index: number;
  question_type: string;
  question_text: string;
  speaker_id: string | null;
  options: VnQuestionOption[];
  next_scene_id: string | null;
  consequences: Record<string, unknown>;
  relationship_impact: Record<string, number>;
  mood_impact: Record<string, number>;
  status: string;
  selected_option_id: string | null;
  answered_at: string | null;
  created_at: string;
}

/** Return type from answerQuestion including the location change result. */
export interface AnswerQuestionResult {
  question: VnQuestion;
  option: VnQuestionOption;
  nextSceneId: string | null;
  locationId?: string;
  locationChanged: boolean;
}

/** Shape the answer endpoint returns. */
interface AnsweredPayload {
  question: VnQuestion;
  option: VnQuestionOption;
  nextSceneId: string | null;
  locationId?: string;
}

let questions: VnQuestion[] = [];
let container: HTMLElement | null = null;
let chatId: string | null = null;
let sceneIndex = 0;

/**
 * Initialize the question cards component.
 * @param containerEl
 * @param currentChatId
 * @param currentSceneIndex
 */
export function initQuestionCards(
  containerEl: HTMLElement,
  currentChatId: string,
  currentSceneIndex: number,
): void {
  container = containerEl;
  chatId = currentChatId;
  sceneIndex = currentSceneIndex;
}

/** Destroy the question cards component. */
export function destroyQuestionCards(): void {
  // Leaving the flag set would wedge the composer: the cards are gone, so
  // nothing can resolve the decision the gate is still waiting on.
  setQuestionPending(false,);
  container = null;
  chatId = null;
  questions = [];
}

/**
 * Load available questions for the current scene from the API.
 * @returns {Promise<void>}
 */
export async function loadQuestions(): Promise<void> {
  if (!chatId) { return; }
  try {
    const res = await apiFetch(`/api/v1/chats/${chatId}/vn-questions?sceneIndex=${sceneIndex}`,);
    if (!res.ok) { return; }
    const data = await safeResponseJson(res,) as Record<string, any>;
    if (data === null) {
      throw new Error("Malformed JSON response",);
    }

    const raw: VnQuestion[] = data.questions ?? data.data ?? [];
    questions = Array.from(raw, (q,) => ({ ...q, options: q.options ?? [], }),);

    setQuestionPending(questions.some((q,) => q.status === "available"),);
    renderQuestions();
  } catch {
    questions = [];
    setQuestionPending(false,);
  }
}

/**
 * Skip a pending question — the escape hatch out of the VN decision gate.
 * @param questionId
 * @returns {Promise<boolean>} true when the skip was accepted.
 */
export async function skipQuestion(questionId: string,): Promise<boolean> {
  if (!chatId) {
    reportSkipFailure();

    return false;
  }

  try {
    const res = await apiFetch(`/api/v1/chats/${chatId}/vn-questions/${questionId}/dismiss`, {
      method: "POST",
    },);

    if (!res.ok) {
      reportSkipFailure();

      return false;
    }
  } catch {
    reportSkipFailure();

    return false;
  }

  questions = questions.filter((q,) => q.id !== questionId);
  setQuestionPending(questions.some((q,) => q.status === "available"),);
  renderQuestions();

  return true;
}

/**
 * A rejected skip leaves the row `available` server-side, so the flag stays set
 * and the gate keeps 409ing. Without this toast the only recovery is a full
 * page reload, which reads as "the button is broken".
 */
function reportSkipFailure(): void {
  document.dispatchEvent(
    new CustomEvent("show-toast", {
      detail: { type: "error", message: t("toasts.vnSkipFailed",), },
    },),
  );
}

/**
 * Answer a question by picking an authored option, then apply its best-effort
 * side effects. The answer is recorded first and returned even when a side
 * effect fails — same contract as `selectChoice`.
 * @param questionId
 * @param optionId
 * @returns {AnswerQuestionResult} on success, null on failure.
 */
export async function answerQuestion(
  questionId: string,
  optionId: string,
): Promise<AnswerQuestionResult | null> {
  return postAnswer(questionId, { optionId, },);
}

/**
 * Answer a question by typing a custom response. The server persists the
 * typed text as a synthesized `provenance: "custom"` option and routes it
 * through the identical downstream path as an option pick (single-shot flip,
 * impact application, next-scene/location response).
 * @param questionId
 * @param freeText - the player's typed answer; trimmed server-side.
 * @returns {AnswerQuestionResult} on success, null on failure.
 */
export async function answerQuestionCustom(
  questionId: string,
  freeText: string,
): Promise<AnswerQuestionResult | null> {
  return postAnswer(questionId, { freeText, },);
}

/**
 * POST an answer body and apply the response's best-effort side effects.
 * @param questionId
 * @param body - `{ optionId }` or `{ freeText }`; the server rejects bodies
 * carrying both or neither.
 */
async function postAnswer(
  questionId: string,
  body: Record<string, string>,
): Promise<AnswerQuestionResult | null> {
  if (!chatId) { return null; }
  const idx = questions.findIndex((q,) => q.id === questionId);
  if (idx === -1) { return null; }

  try {
    const res = await apiFetch(`/api/v1/chats/${chatId}/vn-questions/${questionId}/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json", },
      body: jsonBody(body,),
    },);

    if (!res.ok) {
      document.dispatchEvent(
        new CustomEvent("show-toast", { detail: { type: "error", message: "Failed to answer question", }, },),
      );

      return null;
    }

    const data = await safeResponseJson(res,) as Record<string, any>;
    if (data === null) {
      throw new Error("Malformed JSON response",);
    }

    const { question: returned, option, nextSceneId, locationId, } = data as AnsweredPayload;

    // The server echoes the answered row: its selected_option_id is the
    // picked option id, or the synthesized `custom-…` id for typed answers.
    const updated: VnQuestion = {
      ...returned,
      status: "answered",
      selected_option_id: returned.selected_option_id,
    };

    questions = Array.from(questions, (q, i,) => (i === idx ? updated : q),);
    // Answering one question leaves its siblings 'available' server-side, so
    // the gate stays closed while any remain.
    setQuestionPending(questions.some((q,) => q.status === "available"),);

    let locationChanged = false;
    if (locationId) {
      try {
        const locRes = await apiFetch(`/api/v1/chats/${chatId}/location`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ locationId, },),
        },);

        if (locRes.ok) {
          globalThis.dispatchEvent(
            new CustomEvent(LOCATION_CHANGED_EVENT, {
              detail: { chatId, locationId, locationName: null, },
            },),
          );

          locationChanged = true;
        }
      } catch {
        // Location change is best-effort; the answer itself already persisted.
      }
    }

    renderQuestions();

    return { question: returned, option, nextSceneId, locationId, locationChanged, };
  } catch {
    document.dispatchEvent(
      new CustomEvent("show-toast", { detail: { type: "error", message: "Failed to answer question", }, },),
    );

    return null;
  }
}

/**
 * Internal: dispatch to renderQuestionCards in ./question-cards-render.ts
 */
function renderQuestions(): void {
  if (!container) { return; }
  renderQuestionCards(
    container,
    questions,
    (questionId, optionId,) => {
      void answerQuestion(questionId, optionId,);
    },
    (questionId,) => void skipQuestion(questionId,),
    (questionId, text,) => void answerQuestionCustom(questionId, text,),
  );
}
