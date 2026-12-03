// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 240
/**
 * Inline VN choice/question prompts for the TUI transcript.
 *
 * Both listing routes return only "available" cards for one scene, so every
 * row we render is actionable; a bare option number maps back to the matching
 * decision POST. The TUI has no scene renderer, so the caller supplies the
 * scene index (0 by default, like the web card state's initial value).
 */
import { safeFetch as _realFetch, } from "../../utils";
import { escapeMarkup, } from "../markup";
import { API_BASE, } from "./api";

/** One numbered target: an option of a pending choice or question. */
export interface VnPromptOption {
  id: string;
  text: string;
}

/** A pending card, normalized to the two shapes the TUI needs. */
export interface VnPrompt {
  id: string;
  kind: "choice" | "question";
  text: string;
  options: VnPromptOption[];
}

/** A numbered option, carried with its parent for the decision POST. */
export interface NumberedVnOption {
  number: number;
  prompt: VnPrompt;
  option: VnPromptOption;
}

/** Result of a VN read or decision call. */
export type VnPromptResult<T,> = { ok: true; data: T } | { ok: false; error: string };

let _fetch = _realFetch;

/** Swap the HTTP client (tests only) — mirrors the seam in `chat/api.ts`. */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/** Read a non-empty string, or null when the payload does not carry one. */
function text(value: unknown,): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** Reject arrays, null and primitives before reading named fields. */
function record(value: unknown,): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value,)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Only `available` cards are actionable. A decided, dismissed or malformed
 * row is history: it must never reach the numbered input.
 */
function pending(row: Record<string, unknown>,): boolean {
  if (row.selected === 1 || row.selected === true) { return false; }
  if (text(row.selected_at,) !== null || text(row.answered_at,) !== null) { return false; }
  return row.status === undefined || row.status === "available";
}

function choicePrompt(raw: unknown,): VnPrompt | null {
  const row = record(raw,);
  if (row === null || !pending(row,)) { return null; }
  const id = text(row.id,);
  const label = text(row.label,) ?? text(row.text,);
  if (id === null || label === null) { return null; }
  return { id, kind: "choice", text: label, options: [{ id, text: label, },], };
}

function questionPrompt(raw: unknown,): VnPrompt | null {
  const row = record(raw,);
  if (row === null || !pending(row,)) { return null; }
  const id = text(row.id,);
  const question = text(row.question_text,) ?? text(row.text,);
  if (id === null || question === null || !Array.isArray(row.options,)) { return null; }
  const options: VnPromptOption[] = [];
  for (const rawOption of row.options) {
    const option = record(rawOption,);
    if (option === null) { continue; }
    const optionId = text(option.id,);
    const optionText = text(option.text,);
    if (optionId !== null && optionText !== null) {
      options.push({ id: optionId, text: optionText, },);
    }
  }

  return options.length > 0 ? { id, kind: "question", text: question, options, } : null;
}

/** Both routes answer `{ choices }` / `{ questions }` with meta merged in. */
function rows(body: unknown, key: "choices" | "questions",): unknown[] {
  const root = record(body,);
  if (root === null) { return []; }
  const direct = root[key];
  if (Array.isArray(direct,)) { return direct; }
  const nested = record(root.data,);
  const value = nested?.[key] ?? root.data;
  return Array.isArray(value,) ? value : [];
}

async function listRows(
  url: string,
  sessionToken: string | undefined,
  key: "choices" | "questions",
): Promise<unknown[]> {
  try {
    const result = await _fetch<unknown>(url, {
      auth: sessionToken ? { sessionToken, } : undefined,
      handle401: false,
    },);

    return result.ok ? rows(result.data, key,) : [];
  } catch {
    return [];
  }
}

/** Flatten two bounded GETs into the pending cards the transcript can render. */
export async function loadVnPrompts(options: {
  chatId: string;
  sessionToken?: string;
  sceneIndex: number;
},): Promise<VnPrompt[]> {
  const sceneIndex = Number.isInteger(options.sceneIndex,) && options.sceneIndex >= 0
    ? options.sceneIndex
    : 0;

  const base = `${API_BASE}/api/v1/chats/${encodeURIComponent(options.chatId,)}`;
  const query = `?sceneIndex=${sceneIndex}`;
  // Two reads, no polling and no module cache: a stale card is worse than a
  // second request when the scene changes.
  const rawChoices = await listRows(`${base}/vn-choices${query}`, options.sessionToken, "choices",);

  const rawQuestions = await listRows(`${base}/vn-questions${query}`, options.sessionToken, "questions",);

  const prompts: VnPrompt[] = [];
  for (const raw of rawChoices) {
    const prompt = choicePrompt(raw,);
    if (prompt !== null) { prompts.push(prompt,); }
  }

  for (const raw of rawQuestions) {
    const prompt = questionPrompt(raw,);
    if (prompt !== null) { prompts.push(prompt,); }
  }

  return prompts;
}

/** Assign 1-based numbers across both card kinds, in route order. */
export function numberedOptions(prompts: readonly VnPrompt[],): NumberedVnOption[] {
  const numbered: NumberedVnOption[] = [];
  for (const prompt of prompts) {
    for (const option of prompt.options) {
      numbered.push({ number: numbered.length + 1, prompt, option, },);
    }
  }

  return numbered;
}

/** Numbered transcript rows; server text is escaped before it reaches tags. */
export function formatVnPromptRows(prompts: readonly VnPrompt[],): string[] {
  const rows: string[] = [];
  for (const numbered of numberedOptions(prompts,)) {
    // One row per option keeps the number adjacent to the text it selects.
    const kind = numbered.prompt.kind === "choice" ? "Choice" : "Question";
    rows.push(
      `{bold}{magenta-fg}${kind} ${numbered.number}){/magenta-fg}{/bold} ${escapeMarkup(numbered.prompt.text,)}: ${
        escapeMarkup(numbered.option.text,)
      }`,
    );
  }

  return rows;
}

/** POST the decision a number selected and return its plain-history row. */
export async function answerVnPrompt(options: {
  chatId: string;
  sessionToken?: string;
  prompt: VnPrompt;
  option: VnPromptOption;
},): Promise<VnPromptResult<string>> {
  const id = encodeURIComponent(options.chatId,);
  const path = options.prompt.kind === "choice"
    ? `/api/v1/chats/${id}/vn-choices/${encodeURIComponent(options.prompt.id,)}/select`
    : `/api/v1/chats/${id}/vn-questions/${encodeURIComponent(options.prompt.id,)}/answer`;

  try {
    const result = await _fetch<unknown>(`${API_BASE}${path}`, {
      method: "POST",
      auth: options.sessionToken ? { sessionToken: options.sessionToken, } : undefined,
      // The answer route needs an optionId; the select route needs no body.
      body: options.prompt.kind === "question" ? { optionId: options.option.id, } : undefined,
      handle401: false,
    },);

    if (!result.ok) {
      return { ok: false, error: result.status !== undefined ? `HTTP ${result.status}` : result.error.message, };
    }

    const body = record(result.data,);
    if (body === null) { return { ok: false, error: "Malformed VN decision response", }; }

    if (options.prompt.kind === "choice") {
      const choice = record(body.choice,);
      if (choice === null) { return { ok: false, error: "Malformed VN decision response", }; }
      const label = text(choice.label,) ?? options.option.text;
      return { ok: true, data: `Choice selected: ${label}`, };
    }

    const question = record(body.question,);
    if (question === null) { return { ok: false, error: "Malformed VN decision response", }; }
    const asked = text(question.question_text,) ?? options.prompt.text;
    const answered = text(record(body.option,)?.text,) ?? options.option.text;
    return { ok: true, data: `Question answered: ${asked} — ${answered}`, };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }
}
