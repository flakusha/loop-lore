// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TUI HTTP layer for story orchestration routes (state/configure/actions).
 * Mirrors the content-api Result/setFetch seam; every path is /api/v1-scoped
 * because the routes are mounted under the v1 prefix.
 */
import { safeFetch as _realFetch, } from "../../utils";
import { API_BASE, } from "./api";

/** Result of any story call. */
export type StoryResult<T,> =
  | { ok: true; data: T }
  | { ok: false; error: string; status?: number };

/** GET /chats/:id/story/state payload. */
export interface StoryStateView {
  chatId: string;
  currentTurn: number;
  isPaused: boolean;
  isComplete: boolean;
}

/** Pause/resume reply. */
export interface StoryPausedView {
  ok: true;
  isPaused: boolean;
}

/** Step reply. */
export interface StoryStepView {
  turnId: string;
  actorId: string | null;
  decision: Record<string, unknown> | null;
  response: string | null;
}

/** Escalate reply. */
export interface StoryEscalateView {
  ok: true;
  turnId: string;
  status: string;
}

/** Quality thresholds inside gm_config (four known keys only). */
export interface StoryQualityThresholds {
  accept: number;
  regenerate: number;
  escalate: number;
  maxRegenerations: number;
}

/** Full configure draft; always sent complete (see configureStory). */
export interface StoryConfigDraft {
  turnStrategy: string;
  maxTurns: number | null;
  qualityThresholds: StoryQualityThresholds;
}

/** Chat detail subset used to seed a configure draft (GET /chats/:id). */
export interface StoryChatDetailView {
  turn_strategy?: string | null;
  max_turns?: number | null;
  gm_config?: string | null;
}

let _fetch = _realFetch;

/** Swap the HTTP client (tests only). */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

const enc = encodeURIComponent;

/** Unwrap a `{ data }` envelope; pass bare payloads through. */
function unwrap(payload: unknown,): unknown {
  if (payload !== null && typeof payload === "object" && !Array.isArray(payload,)) {
    const keys = Object.keys(payload,);
    if (keys.includes("data",) && keys.every((key,) => key === "data" || key === "meta") && "data" in payload) {
      return payload.data;
    }
  }

  return payload;
}

/** One authenticated JSON call against `/api/v1...`. */
async function call<T,>(
  path: string,
  sessionToken: string | undefined,
  init: { method?: string; body?: unknown } = {},
): Promise<StoryResult<T>> {
  try {
    const result = await _fetch<unknown>(`${API_BASE}${path}`, {
      method: init.method ?? "GET",
      auth: sessionToken ? { sessionToken, } : undefined,
      body: init.body,
      handle401: false,
    },);

    if (!result.ok) {
      return {
        ok: false,
        error: result.status !== undefined ? `HTTP ${result.status}` : result.error.message,
        status: result.status,
      };
    }

    return { ok: true, data: unwrap(result.data,) as T, };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }
}

/** GET /chats/:id/story/state — turn snapshot. */
export function loadStoryState(options: {
  chatId: string;
  sessionToken?: string;
},): Promise<StoryResult<StoryStateView>> {
  return call(`/api/v1/chats/${enc(options.chatId,)}/story/state`, options.sessionToken,);
}

/** GET /chats/:id — chat detail subset used to seed a configure draft. */
export function loadStoryChatDetail(options: {
  chatId: string;
  sessionToken?: string;
},): Promise<StoryResult<StoryChatDetailView>> {
  return call(`/api/v1/chats/${enc(options.chatId,)}`, options.sessionToken,);
}

/**
 * Build the POST /story/configure body from a draft. Only the four known
 * threshold keys are sent. An unset maxTurns is omitted (the route schema
 * rejects null; omission is what nulls the stored column server-side).
 * @param draft - full configure draft
 * @returns the request body
 */
export function buildStoryConfigureBody(draft: StoryConfigDraft,): {
  turnStrategy: string;
  maxTurns?: number;
  qualityThresholds: StoryQualityThresholds;
} {
  const t = draft.qualityThresholds;
  return {
    turnStrategy: draft.turnStrategy,
    ...(draft.maxTurns === null ? {} : { maxTurns: draft.maxTurns, }),
    qualityThresholds: {
      accept: t.accept,
      regenerate: t.regenerate,
      escalate: t.escalate,
      maxRegenerations: t.maxRegenerations,
    },
  };
}

/**
 * POST /chats/:id/story/configure with the FULL draft. The backend nulls
 * any omitted turnStrategy/maxTurns, so partial submits would clear the
 * stored values — callers must seed the draft from the chat detail first.
 */
export function configureStory(options: {
  chatId: string;
  draft: StoryConfigDraft;
  sessionToken?: string;
},): Promise<StoryResult<{ ok: true }>> {
  return call(`/api/v1/chats/${enc(options.chatId,)}/story/configure`, options.sessionToken, {
    method: "POST",
    body: buildStoryConfigureBody(options.draft,),
  },);
}

/** POST /chats/:id/story/pause. */
export function pauseStory(options: {
  chatId: string;
  sessionToken?: string;
},): Promise<StoryResult<StoryPausedView>> {
  return call(`/api/v1/chats/${enc(options.chatId,)}/story/pause`, options.sessionToken, { method: "POST", },);
}

/** POST /chats/:id/story/resume. */
export function resumeStory(options: {
  chatId: string;
  sessionToken?: string;
},): Promise<StoryResult<StoryPausedView>> {
  return call(`/api/v1/chats/${enc(options.chatId,)}/story/resume`, options.sessionToken, { method: "POST", },);
}

/** POST /chats/:id/story/step. */
export function stepStory(options: {
  chatId: string;
  sessionToken?: string;
},): Promise<StoryResult<StoryStepView>> {
  return call(`/api/v1/chats/${enc(options.chatId,)}/story/step`, options.sessionToken, { method: "POST", body: {}, },);
}

/** POST /chats/:id/story/narration — inject a narration beat. */
export function injectStoryNarration(options: {
  chatId: string;
  text: string;
  sessionToken?: string;
},): Promise<StoryResult<{ ok: true }>> {
  return call(`/api/v1/chats/${enc(options.chatId,)}/story/narration`, options.sessionToken, {
    method: "POST",
    body: { text: options.text, },
  },);
}

/** POST /chats/:id/gm/escalate (not /story/escalate). */
export function escalateStory(options: {
  chatId: string;
  sessionToken?: string;
},): Promise<StoryResult<StoryEscalateView>> {
  return call(`/api/v1/chats/${enc(options.chatId,)}/gm/escalate`, options.sessionToken, {
    method: "POST",
    body: {},
  },);
}
