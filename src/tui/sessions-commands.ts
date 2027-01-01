// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TUI command surface for account sessions: list, revoke.
 *
 *   /sessions            — list the caller's sessions with a `← current` marker
 *   /sessions revoke <n> — DELETE the n-th listed session (server refuses the
 *                          current session with 400; the error is surfaced)
 *   /sessions switch <n> — NOT supported: the server rotates the session
 *                          cookie (Set-Cookie), and the TUI authenticates with
 *                          a session-token header it cannot swap, so switching
 *                          prints a one-line explanation instead.
 *
 * Routes (server): GET /api/v1/sessions, DELETE /api/v1/sessions/:id
 * (src/routes/sessions.ts:92/:210, mounted in src/routes/v1/base-surface.ts).
 */
import { safeFetch as _realFetch, } from "../utils";
import { parseIntOr, } from "../utils/parse-number";
import { API_BASE, type CommandDescriptor, } from "./chat/api";
import type { ChatHost, ChatMessage, } from "./chat/types";

/** Client-only commands this module adds to the completion/help strip. */
export const SESSIONS_COMMANDS: CommandDescriptor[] = [
  { name: "sessions", descriptionKey: "commands.sessions", },
];

/** Result of one sessions API call. */
export type SessionsResult<T,> = { ok: true; data: T } | { ok: false; error: string };

let _fetch = _realFetch;

/** Swap the HTTP client (tests only) — mirrors `chat/api.ts setFetch`. */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/** One session row as the list endpoint sanitizes it. */
export interface SessionRow {
  id: string;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
  lastActivity: string;
  isCurrent: boolean;
}

/** One authenticated call against the sessions surface. */
async function call<T,>(
  path: string,
  sessionToken: string | undefined,
  init: { method?: string; parseJson?: boolean } = {},
): Promise<SessionsResult<T>> {
  try {
    const result = await _fetch<unknown>(`${API_BASE}${path}`, {
      method: init.method ?? "GET",
      auth: sessionToken ? { sessionToken, } : undefined,
      handle401: false,
      ...(init.parseJson === false ? { parseJson: false, } : {}),
    },);

    if (!result.ok) {
      return {
        ok: false,
        error: result.status !== undefined ? `HTTP ${result.status}` : result.error.message,
      };
    }

    return { ok: true, data: result.data as T, };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }
}

/** @returns the caller's sessions, most recent first (server ordering). */
export async function listSessions(
  sessionToken: string | undefined,
): Promise<SessionsResult<SessionRow[]>> {
  const result = await call<{ data: SessionRow[] }>("/api/v1/sessions?pageSize=50", sessionToken,);
  return result.ok ? { ok: true, data: result.data.data ?? [], } : result;
}

/**
 * Force-logout one session by id. The server answers 204 on success and 400
 * when the id is the caller's current session.
 * @returns ok with the revoked session id on success
 */
export async function revokeSession(
  sessionId: string,
  sessionToken: string | undefined,
): Promise<SessionsResult<{ sessionId: string }>> {
  const result = await call<void>(
    `/api/v1/sessions/${encodeURIComponent(sessionId,)}`,
    sessionToken,
    { method: "DELETE", parseJson: false, },
  );

  return result.ok ? { ok: true, data: { sessionId, }, } : result;
}

/** Print one system line in the transcript. */
function status(host: ChatHost, content: string,): void {
  const message: ChatMessage = { id: crypto.randomUUID(), role: "system", content, };
  host.addMessage(message,);
}

/** Shorten a user-agent to its head for the listing row. */
function shortAgent(userAgent: string | null,): string {
  if (!userAgent) { return "?"; }
  const trimmed = userAgent.trim();
  return trimmed.length > 40 ? `${trimmed.slice(0, 39,)}…` : trimmed;
}

/** Render one session row for the numbered listing. */
function row(session: SessionRow,): string {
  const marker = session.isCurrent ? " ← current" : "";
  return `${session.id.slice(0, 8,)}  ${session.ip ?? "?"}  ${shortAgent(session.userAgent,)}  ${
    session.createdAt.slice(0, 10,)
  }  ${session.lastActivity.slice(0, 10,)}${marker}`;
}

/** Render results as numbered rows for stateless `<n>` selection. */
function numbered(rows: string[], hint: string,): string {
  return rows.length > 0
    ? `${rows.map((entry, index,) => `${index + 1}. ${entry}`).join("\n",)}\n${hint}`
    : "(none)";
}

const USAGE = "Usage: /sessions | /sessions revoke <n> | /sessions switch <n>";

/**
 * Dispatch `/sessions` commands. Returns false for unowned commands; unknown
 * subcommands print usage instead of falling through to the send path.
 * @param host - chat widget host
 * @param text - input starting with `/sessions`
 */
export async function dispatchSessionsCommand(host: ChatHost, text: string,): Promise<boolean> {
  if (!/^\/sessions(?:\s|$)/.test(text,)) { return false; }

  const rest = text.slice("/sessions".length,).trim();
  const [sub, nArg,] = rest.split(/\s+/,);

  if (!sub) {
    const result = await listSessions(host.sessionToken,);
    if (!result.ok) {
      host.showError(`Sessions failed: ${result.error}`,);
      return true;
    }

    status(host, numbered(result.data.map(row,), "/sessions revoke <n>",),);
    return true;
  }

  if (sub === "switch") {
    status(
      host,
      "Switch is not available here: the server rotates the session cookie, and the TUI authenticates with a session token instead.",
    );

    return true;
  }

  if (sub !== "revoke") {
    host.showError(USAGE,);
    return true;
  }

  if (!/^\d+$/.test(nArg ?? "",)) {
    host.showError("Usage: /sessions revoke <n>",);
    return true;
  }

  const listing = await listSessions(host.sessionToken,);
  if (!listing.ok) {
    host.showError(`Sessions failed: ${listing.error}`,);
    return true;
  }

  const target = listing.data[parseIntOr(nArg ?? "", 0,) - 1];
  if (!target) {
    host.showError(`No session #${nArg}. Run /sessions to list.`,);
    return true;
  }

  if (target.isCurrent) {
    host.showError("Cannot revoke the current session — log out instead.",);
    return true;
  }

  const result = await revokeSession(target.id, host.sessionToken,);
  if (!result.ok) {
    host.showError(`Revoke failed: ${result.error}`,);
    return true;
  }

  status(host, `Revoked session ${target.id.slice(0, 8,)}.`,);
  return true;
}
