// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * admin-harness-queue-form.ts — the enqueue form contract and error mapping.
 *
 * Split out of admin-harness-queue.ts for the file-size gate; the panel
 * component re-exports these, so consumers keep importing there.
 */
import { toDate, } from "../../utils/date";
import { getThrownErrorMessage, } from "../fe-fetch";
import { t, } from "./i18n";

/** The enqueue form, bound field-for-field by the panel partial. */
export interface HarnessQueueEnqueueForm {
  profile: string;
  prompt: string;
  chatId: string;
  actorId: string;
  turnKey: string;
  model: string;
  priority: string;
  deadline: string;
  worktreeRef: string;
  batchId: string;
}

/** POST body for /harness/queue; blank optionals are absent, not empty. */
export interface HarnessQueueEnqueuePayload {
  turns: {
    profile: string;
    prompt: string;
    chatId: string;
    actorId: string;
    turnKey?: string;
    model?: string;
    priority?: number;
    deadline?: string;
    worktreeRef?: string;
  }[];
  batchId?: string;
}

/** `optional` marks a non-finite priority or a non-date-time deadline. */
export type HarnessQueuePayloadResult =
  | { ok: true; payload: HarnessQueueEnqueuePayload }
  | { ok: false; reason: "required" | "optional" };

/** The route date-time format needs a time component, not a bare date. */
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/**
 * Build the enqueue body from the form, mirroring the route contract:
 * non-empty strings, finite priority, ISO date-time; blank optionals omitted.
 * `worktreeRef` passes through untouched — the route resolves it against the
 * request principal and the server cwd, so the client cannot preempt it.
 * @param form - the panel form state
 * @returns the payload or the first validation failure
 */
export function buildHarnessQueueEnqueuePayload(form: HarnessQueueEnqueueForm,): HarnessQueuePayloadResult {
  const profile = form.profile.trim();
  const prompt = form.prompt.trim();
  const chatId = form.chatId.trim();
  const actorId = form.actorId.trim();
  if (!profile || !prompt || !chatId || !actorId) { return { ok: false, reason: "required", }; }

  const turn: HarnessQueueEnqueuePayload["turns"][number] = { profile, prompt, chatId, actorId, };
  const turnKey = form.turnKey.trim();
  if (turnKey) { turn.turnKey = turnKey; }
  const model = form.model.trim();
  if (model) { turn.model = model; }
  const worktreeRef = form.worktreeRef.trim();
  if (worktreeRef) { turn.worktreeRef = worktreeRef; }

  const priorityRaw = form.priority.trim();
  if (priorityRaw) {
    const priority = Number(priorityRaw,);
    if (!Number.isFinite(priority,)) { return { ok: false, reason: "optional", }; }
    turn.priority = priority;
  }

  const deadlineRaw = form.deadline.trim();
  if (deadlineRaw) {
    const parsed = toDate(deadlineRaw,);
    if (!DATE_TIME.test(deadlineRaw,) || Number.isNaN(parsed.getTime(),)) {
      return { ok: false, reason: "optional", };
    }

    turn.deadline = parsed.toISOString();
  }

  const payload: HarnessQueueEnqueuePayload = { turns: [turn,], };
  const batchId = form.batchId.trim();
  if (batchId) { payload.batchId = batchId; }
  return { ok: true, payload, };
}

/**
 * The message shown for a failed queue request.
 *
 * `apiFetch` throws on every non-2xx; a 403 (no admin grant) and a 401 (no
 * session) are expected states here. `feFetch` throws a bare
 * `Error("Unauthorized")` on a 401, so the message is the only signal there.
 * @param error - the error the request threw
 * @param fallbackKey - i18n key used when the failure carried no reason
 * @returns the message to show
 */
export function harnessQueueErrorMessage(error: unknown, fallbackKey: string,): string {
  const status = (error as { status?: number } | null)?.status;
  if (status === 403) { return t("harnessQueue.forbidden",); }
  if (status === 401 || (error instanceof Error && error.message === "Unauthorized")) {
    return t("harnessQueue.unauthorized",);
  }

  return getThrownErrorMessage(error, t(fallbackKey,),); // i18n-dynamic-key
}
