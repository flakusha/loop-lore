// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TUI command surface for the story turn order: `/turn` lists the chat's
 * participants with their initiative, `/turn set <n> <initiative>` patches one
 * participant's initiative (PUT /chats/:id/participants/:actorId). Stateless
 * like `/chars`: the list is re-fetched and re-sorted on every call, so no
 * selection cache can drift when the chat changes. There is no explicit
 * next/skip advance — the server auto-advances the turn (src/chat/service/
 * turn-order.ts), so this surface is read/adjust only.
 */
import { safeFetch as _realFetch, } from "../../utils";
import { parseIntOr, } from "../../utils/parse-number";
import { API_BASE, type CommandDescriptor, loadMessages, } from "./api";
import type { ChatHost, } from "./types";

/** Client-only commands this module adds to the completion/help strip. */
export const TURN_COMMANDS: CommandDescriptor[] = [
  { name: "turn", descriptionKey: "commands.turn", },
];

/** Result of one turn-order API call. */
export type TurnResult<T,> = { ok: true; data: T } | { ok: false; error: string };

let _fetch = _realFetch;

/** Swap the HTTP client (tests only) — mirrors `chat/api.ts setFetch`. */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/** One authenticated JSON call; routes return either `{ data }` or a bare body. */
async function call<T,>(
  path: string,
  sessionToken: string | undefined,
  init: { method?: string; body?: unknown } = {},
): Promise<TurnResult<T>> {
  try {
    const result = await _fetch<unknown>(`${API_BASE}${path}`, {
      method: init.method ?? "GET",
      auth: sessionToken ? { sessionToken, } : undefined,
      body: init.body,
      handle401: false,
    },);

    if (!result.ok) {
      return { ok: false, error: result.status !== undefined ? `HTTP ${result.status}` : result.error.message, };
    }

    const data = result.data;
    if (data !== null && typeof data === "object" && !Array.isArray(data,) && "data" in data) {
      return { ok: true, data: data.data as T, };
    }

    return { ok: true, data: data as T, };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }
}

/** One participant row from GET /chats/:id/participants. */
export interface TurnParticipant {
  actor_id: string;
  display_name: string;
  role_in_chat: string;
  initiative: number | null;
}

/**
 * Display order shared by listing and `/turn set` resolution: narrator/ai/npc
 * first, then actor id — mirrors the server turn-order resolver.
 */
export function sortParticipants(rows: TurnParticipant[],): TurnParticipant[] {
  const typeOrder: Record<string, number> = { narrator: 0, ai: 1, npc: 2, };
  return [...rows,].sort((a, b,) => {
    const aOrder = typeOrder[a.role_in_chat] ?? 99;
    const bOrder = typeOrder[b.role_in_chat] ?? 99;
    if (aOrder !== bOrder) { return aOrder - bOrder; }
    return a.actor_id.localeCompare(b.actor_id,);
  },);
}

/** List the active chat's participants (turn order + initiative). */
export function listTurnOrder(
  chatId: string,
  sessionToken: string | undefined,
): Promise<TurnResult<TurnParticipant[]>> {
  return call(`/api/v1/chats/${encodeURIComponent(chatId,)}/participants`, sessionToken,);
}

/** Set one participant's initiative (PUT /chats/:id/participants/:actorId). */
export function setInitiative(
  chatId: string,
  actorId: string,
  initiative: number,
  sessionToken: string | undefined,
): Promise<TurnResult<{ ok: boolean }>> {
  return call(
    `/api/v1/chats/${encodeURIComponent(chatId,)}/participants/${encodeURIComponent(actorId,)}`,
    sessionToken,
    { method: "PUT", body: { initiative, }, },
  );
}

/** Render results as numbered rows for stateless `<n>` selection. */
function numbered(rows: string[], hint: string,): string {
  return rows.length > 0 ? `${rows.map((row, index,) => `${index + 1}. ${row}`).join("\n",)}\n${hint}` : "(none)";
}

/** Print one system line in the transcript. */
function status(host: ChatHost, content: string,): void {
  host.addMessage({ id: crypto.randomUUID(), role: "system", content, },);
}

/** @returns the chat's participants in display order, or null when the fetch failed (error already shown). */
async function orderedParticipants(
  host: ChatHost,
  chatId: string,
): Promise<TurnParticipant[] | null> {
  const result = await listTurnOrder(chatId, host.sessionToken,);
  if (!result.ok) {
    host.showError(`Turn order failed: ${result.error}`,);
    return null;
  }

  return sortParticipants(result.data,);
}

/** Render the numbered turn-order listing into the transcript. */
function renderTurnOrder(host: ChatHost, participants: TurnParticipant[],): void {
  const rows = participants.map((p,) =>
    `${p.display_name} (${p.role_in_chat}) — initiative: ${p.initiative ?? "none"}`
  );

  status(host, numbered(rows, "/turn set <n> <initiative>",),);
}

/**
 * Dispatch turn-order slash commands. Returns false for unowned commands.
 * @param host - chat widget host
 * @param text - trimmed input starting with `/`
 */
export async function dispatchTurnCommand(host: ChatHost, text: string,): Promise<boolean> {
  const [cmd, ...rest] = text.split(/\s+/,);
  if (cmd !== "/turn") { return false; }

  const chatId = host.chatId;
  if (!chatId) { return false; }

  const arg = rest.join(" ",).trim();
  if (!arg) {
    const participants = await orderedParticipants(host, chatId,);
    if (participants) { renderTurnOrder(host, participants,); }
    return true;
  }

  const match = /^set\s+(\d+)\s+(-?\d+(?:\.\d+)?)$/.exec(arg,);
  if (!match) {
    host.showError("Usage: /turn set <n> <initiative>",);
    return true;
  }

  const index = parseIntOr(match[1]!, 0,) - 1;
  const initiative = Number(match[2],);
  const participants = await orderedParticipants(host, chatId,);
  if (!participants) { return true; }

  const target = participants[index];
  if (!target) {
    host.showError(`No participant ${match[1]}. Run /turn to list.`,);
    return true;
  }

  const result = await setInitiative(chatId, target.actor_id, initiative, host.sessionToken,);
  if (!result.ok) {
    host.showError(`Turn set failed: ${result.error}`,);
    return true;
  }

  status(host, `Initiative for ${target.display_name} set to ${initiative}.`,);
  renderTurnOrder(
    host,
    participants.map((p,) => p.actor_id === target.actor_id ? { ...p, initiative, } : p),
  );

  await loadMessages(host,);
  return true;
}
