// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * `/mem` — minimal actor-memory surface for the TUI: list, add, delete and
 * carry. Memory commands act on the chat's active actor (the impersonated
 * participant, else the first participant in display order). Listing renders
 * numbered rows so `<n>` selects statelessly on delete/carry.
 */
import { safeFetch as _realFetch, } from "../../utils";
import { parseIntOr, } from "../../utils/parse-number";
import { API_BASE, type CommandDescriptor, } from "./api";
import { listParticipants, type ParticipantRow, } from "./group-commands";
import type { ChatHost, } from "./types";

/** Client-only commands this module adds to the completion/help strip. */
export const MEMORY_COMMANDS: CommandDescriptor[] = [
  { name: "mem", descriptionKey: "commands.mem", },
];

/**
 * Client-side cap on `/mem add` content. The HTTP body schema leaves
 * `content` unbounded, so mirror the persisted-text card caps (5000) to keep
 * one oversized line out of the prompt budget.
 */
const MAX_MEMORY_CONTENT_LENGTH = 5000;

/** Rows fetched per listing; delete/carry resolve `<n>` against this page. */
const LIST_LIMIT = 20;

/** One row of GET /api/v1/actors/:actorId/memories (fields read here). */
export interface MemoryRow {
  id: string;
  content: string;
  memory_type?: string | null;
  importance?: number | null;
  pinned?: boolean | null;
}

/** Result of one memory API call. */
export type MemoryResult<T,> = { ok: true; data: T } | { ok: false; error: string };

let _fetch = _realFetch;

/** Swap the HTTP client (tests only) — mirrors `chat/api.ts setFetch`. */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/** @returns the payload from either `{ data }` or a bare response body. */
function unwrap<T,>(body: unknown,): T {
  if (body !== null && typeof body === "object" && !Array.isArray(body,) && "data" in body) {
    return (body as { data: T }).data;
  }

  return body as T;
}

/** One authenticated JSON call; routes return either `{ data }` or a bare body. */
async function call<T,>(
  path: string,
  sessionToken: string | undefined,
  init: { method?: string; body?: unknown } = {},
): Promise<MemoryResult<T>> {
  try {
    const result = await _fetch<unknown>(`${API_BASE}/api/v1${path}`, {
      method: init.method ?? "GET",
      auth: sessionToken ? { sessionToken, } : undefined,
      body: init.body,
      handle401: false,
    },);

    if (!result.ok) {
      return { ok: false, error: result.status !== undefined ? `HTTP ${result.status}` : result.error.message, };
    }

    return { ok: true, data: unwrap<T>(result.data,), };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }
}

/**
 * List the actor's memories, top by importance (the server's default order).
 * @param actorId - owner actor
 * @param type - optional `?type=` memory-type filter
 */
export function listMemories(
  actorId: string,
  type: string | undefined,
  sessionToken: string | undefined,
): Promise<MemoryResult<MemoryRow[]>> {
  const query = type === undefined ? "" : `?type=${encodeURIComponent(type,)}`;
  return call(`/actors/${encodeURIComponent(actorId,)}/memories${query}`, sessionToken,);
}

/** Create one memory for the actor. */
export function addMemory(
  actorId: string,
  content: string,
  sessionToken: string | undefined,
): Promise<MemoryResult<MemoryRow>> {
  return call(`/actors/${encodeURIComponent(actorId,)}/memories`, sessionToken, {
    method: "POST",
    body: { content, },
  },);
}

/** Delete one memory by id. */
export function deleteMemory(
  actorId: string,
  memoryId: string,
  sessionToken: string | undefined,
): Promise<MemoryResult<{ ok: boolean }>> {
  return call(
    `/actors/${encodeURIComponent(actorId,)}/memories/${encodeURIComponent(memoryId,)}`,
    sessionToken,
    { method: "DELETE", },
  );
}

/** Carry a memory into a chat as a chat-scoped copy. */
export function carryMemory(
  actorId: string,
  memoryId: string,
  chatId: string,
  sessionToken: string | undefined,
): Promise<MemoryResult<{ ok: boolean }>> {
  return call(
    `/actors/${encodeURIComponent(actorId,)}/memories/${encodeURIComponent(memoryId,)}/carry`,
    sessionToken,
    { method: "POST", body: { chatId, }, },
  );
}

/**
 * @param host - chat widget host
 * @returns the active actor id: the impersonated participant, else the first
 * participant in display order; undefined in `data` when the chat has no
 * participants; `ok: false` when the roster fetch failed.
 */
async function activeActorId(
  host: ChatHost,
): Promise<{ ok: true; data?: string } | { ok: false; error: string }> {
  const chatId = host.chatId;
  if (chatId == null) { return { ok: true, data: undefined, }; }

  const people = await listParticipants(chatId, host.sessionToken,);
  if (!people.ok) { return { ok: false, error: people.error, }; }

  const rows: ParticipantRow[] = people.data;
  return { ok: true, data: rows.find((p,) => p.impersonate_actor_id)?.impersonate_actor_id ?? rows[0]?.actor_id, };
}

/** Print one system line in the transcript. */
function status(host: ChatHost, content: string,): void {
  host.addMessage({ id: crypto.randomUUID(), role: "system", content, },);
}

/** Render results as numbered rows for stateless `<n>` selection. */
function numbered(rows: string[], hint: string,): string {
  return rows.length > 0 ? `${rows.map((row, index,) => `${index + 1}. ${row}`).join("\n",)}\n${hint}` : "(none)";
}

/**
 * Fetch the current listing page, for `<n>` resolution.
 * @returns the rows, or undefined after printing an error
 */
async function fetchRows(
  host: ChatHost,
  actorId: string,
  type: string | undefined,
): Promise<MemoryRow[] | undefined> {
  const listed = await listMemories(actorId, type, host.sessionToken,);
  if (!listed.ok) {
    host.showError(`Memories failed: ${listed.error}`,);
    return undefined;
  }

  return listed.data;
}

/**
 * Resolve a 1-based `<n>` against a freshly fetched listing.
 * @returns the row, or undefined after printing an error
 */
async function resolveRow(
  host: ChatHost,
  actorId: string,
  token: string,
): Promise<MemoryRow | undefined> {
  const rows = await fetchRows(host, actorId, undefined,);
  if (rows === undefined) { return undefined; }

  const row = rows[parseIntOr(token, 0,) - 1];
  if (row === undefined) {
    host.showError(`No memory #${token}. Run /mem to list.`,);
    return undefined;
  }

  return row;
}

/**
 * Dispatch `/mem` subcommands. Returns false for unowned commands.
 * @param host - chat widget host
 * @param text - trimmed input starting with `/`
 */
export async function dispatchMemoryCommand(host: ChatHost, text: string,): Promise<boolean> {
  const [cmd, sub, ...rest] = text.split(/\s+/,);
  if (cmd !== "/mem") { return false; }

  const arg = rest.join(" ",).trim();
  if (sub !== undefined && sub !== "list" && sub !== "add" && sub !== "delete" && sub !== "carry") {
    host.showError("Usage: /mem [list [type] | add <content> | delete <n> confirm | carry <n>]",);
    return true;
  }

  if (host.chatId == null) {
    host.showError("No active chat. Create or select a chat first.",);
    return true;
  }

  const chatId = host.chatId;
  const active = await activeActorId(host,);
  if (!active.ok) {
    host.showError(`Memories failed: ${active.error}`,);
    return true;
  }

  const actorId = active.data;
  if (actorId === undefined) {
    host.showError("No participant in this chat to manage memories for.",);
    return true;
  }

  if (sub === "add") {
    if (arg === "") {
      host.showError("Usage: /mem add <content>",);
      return true;
    }

    if (arg.length > MAX_MEMORY_CONTENT_LENGTH) {
      host.showError(`Memory content too long (${arg.length} > ${MAX_MEMORY_CONTENT_LENGTH} chars).`,);
      return true;
    }

    const added = await addMemory(actorId, arg, host.sessionToken,);
    if (!added.ok) {
      host.showError(`Memory add failed: ${added.error}`,);
      return true;
    }

    status(host, `Memory added [${added.data.id}].`,);
    return true;
  }

  if (sub === "delete") {
    const tokens = arg.split(/\s+/,);
    const target = tokens[0] ?? "";
    const confirmed = tokens.slice(1,).includes("confirm",) || tokens.slice(1,).includes("--yes",);
    if (!/^\d+$/.test(target,)) {
      host.showError("Usage: /mem delete <n> confirm — run /mem to list.",);
      return true;
    }

    const row = await resolveRow(host, actorId, target,);
    if (row === undefined) { return true; }

    if (!confirmed) {
      status(
        host,
        `Delete memory #${target} [${row.id}]: ${row.content.slice(0, 80,)}\nRe-run with "confirm" to delete.`,
      );

      return true;
    }

    const removed = await deleteMemory(actorId, row.id, host.sessionToken,);
    if (!removed.ok) {
      host.showError(`Memory delete failed: ${removed.error}`,);
      return true;
    }

    status(host, `Memory [${row.id}] deleted.`,);
    return true;
  }

  if (sub === "carry") {
    if (!/^\d+$/.test(arg,)) {
      host.showError("Usage: /mem carry <n> — run /mem to list.",);
      return true;
    }

    const row = await resolveRow(host, actorId, arg,);
    if (row === undefined) { return true; }

    const carried = await carryMemory(actorId, row.id, chatId, host.sessionToken,);
    if (!carried.ok) {
      host.showError(`Memory carry failed: ${carried.error}`,);
      return true;
    }

    status(host, `Memory [${row.id}] carried into this chat.`,);
    return true;
  }

  // `/mem` and `/mem list [type]` — the first trailing token is the type filter.
  const type = sub === "list" && arg !== "" ? arg.split(/\s+/,)[0] : undefined;
  const rows = await fetchRows(host, actorId, type,);
  if (rows === undefined) { return true; }

  status(
    host,
    numbered(
      rows.slice(0, LIST_LIMIT,).map((row,) =>
        `${row.pinned === true ? "[pin] " : ""}${row.content.slice(0, 80,)} [${row.id}]${
          row.memory_type ? ` (${row.memory_type})` : ""
        }`
      ),
      "/mem delete <n> confirm | /mem carry <n>",
    ),
  );

  return true;
}
