// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 316
// Single TUI chat-settings HTTP client surface; settings endpoints share one Result/fetch seam.

/**
 * TUI HTTP layer for chat lifecycle/settings routes (rename, update, delete,
 * group conversion, template migration, scheduled messages, reminders,
 * context/prompt previews, owners, invites, backgrounds).
 *
 * Route paths verified against src/routes (chats/manage.ts,
 * chats/convert-to-group.ts, scheduled/index.ts, chat-context/index.ts,
 * chats/prompt-sections.ts, chats/prompt-template.ts, chats/owners.ts,
 * chats/ownership.ts, invites.ts, chat-backgrounds/*), mounted under `/api/v1`.
 * Envelope: most routes answer a bare payload (`jsonResponse` merges `meta`);
 * a few wrap as `{ data, meta }` — unwrapped here.
 */
import { safeFetch as _realFetch, } from "../../utils";
import { API_BASE, } from "./api";

/** Result of any chat-settings call. */
export type ChatSettingsResult<T,> =
  | { ok: true; data: T }
  | { ok: false; error: string; status?: number };

/** Loose row payload for endpoints whose full shape this layer does not render. */
export type SettingsRow = Record<string, unknown>;

/** Prompt-template summary: source + prompt length only, never the prompt text. */
export interface PromptTemplateSummary {
  source: string;
  length: number;
}

/** Payload of GET /chats/:id/owners. */
export interface OwnersListData {
  chatId: string;
  owners: string[];
}

/** Payload of POST /invites/:code/join. */
export interface JoinData {
  chatId: string;
  alreadyMember: boolean;
}

let _fetch = _realFetch;

/** Swap the HTTP client (tests only). */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

interface CallOptions {
  method?: string;
  body?: unknown;
}

/** Unwrap a `{ data, meta }` envelope; pass bare payloads (arrays included) through. */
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
  options: CallOptions = {},
): Promise<ChatSettingsResult<T>> {
  try {
    const result = await _fetch<unknown>(`${API_BASE}${path}`, {
      method: options.method ?? "GET",
      auth: sessionToken ? { sessionToken, } : undefined,
      body: options.body,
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

const enc = encodeURIComponent;

/** POST /chats/:id/rename — routes/chats/manage.ts. */
export function renameChat(options: {
  chatId: string;
  name: string;
  sessionToken?: string;
},): Promise<ChatSettingsResult<SettingsRow>> {
  return call<SettingsRow>(`/api/v1/chats/${enc(options.chatId,)}/rename`, options.sessionToken, {
    method: "POST",
    body: { name: options.name, },
  },);
}

/** PUT /chats/:id — partial chat-settings patch (only sent keys are applied). */
export function updateChat(options: {
  chatId: string;
  patch: Record<string, unknown>;
  sessionToken?: string;
},): Promise<ChatSettingsResult<SettingsRow>> {
  return call<SettingsRow>(`/api/v1/chats/${enc(options.chatId,)}`, options.sessionToken, {
    method: "PUT",
    body: options.patch,
  },);
}

/** DELETE /chats/:id — hard delete (204; mapped to `{ deleted: true }`). */
export async function deleteChat(options: {
  chatId: string;
  sessionToken?: string;
},): Promise<ChatSettingsResult<{ deleted: true }>> {
  const result = await call<unknown>(`/api/v1/chats/${enc(options.chatId,)}`, options.sessionToken, {
    method: "DELETE",
  },);

  return result.ok ? { ok: true, data: { deleted: true, }, } : result;
}

/** POST /chats/:id/convert-to-group. */
export function convertToGroup(options: {
  chatId: string;
  sessionToken?: string;
},): Promise<ChatSettingsResult<SettingsRow>> {
  return call<SettingsRow>(`/api/v1/chats/${enc(options.chatId,)}/convert-to-group`, options.sessionToken, {
    method: "POST",
    body: {},
  },);
}

/** POST /chats/:id/migrate — template migration, `templateId` only. */
export function migrateChat(options: {
  chatId: string;
  templateId: string;
  sessionToken?: string;
},): Promise<ChatSettingsResult<SettingsRow>> {
  return call<SettingsRow>(`/api/v1/chats/${enc(options.chatId,)}/migrate`, options.sessionToken, {
    method: "POST",
    body: { templateId: options.templateId, },
  },);
}

/** GET /chats/:id/scheduled — parked messages, soonest first. */
export function loadScheduled(options: {
  chatId: string;
  sessionToken?: string;
},): Promise<ChatSettingsResult<SettingsRow[]>> {
  return call<SettingsRow[]>(`/api/v1/chats/${enc(options.chatId,)}/scheduled`, options.sessionToken,);
}

/** POST /chats/:id/scheduled — park `body` for delivery at ISO `sendAt`. */
export function createScheduled(options: {
  chatId: string;
  body: string;
  sendAt: string;
  sessionToken?: string;
},): Promise<ChatSettingsResult<SettingsRow>> {
  return call<SettingsRow>(`/api/v1/chats/${enc(options.chatId,)}/scheduled`, options.sessionToken, {
    method: "POST",
    body: { body: options.body, sendAt: options.sendAt, },
  },);
}

/** DELETE /chats/:id/scheduled/:scheduledId — author-only cancel. */
export function cancelScheduled(options: {
  chatId: string;
  scheduledId: string;
  sessionToken?: string;
},): Promise<ChatSettingsResult<SettingsRow>> {
  return call<SettingsRow>(
    `/api/v1/chats/${enc(options.chatId,)}/scheduled/${enc(options.scheduledId,)}`,
    options.sessionToken,
    { method: "DELETE", },
  );
}

/** GET /reminders — the caller's pending reminders. */
export function loadReminders(options: {
  sessionToken?: string;
} = {},): Promise<ChatSettingsResult<SettingsRow[]>> {
  return call<SettingsRow[]>("/api/v1/reminders", options.sessionToken,);
}

/** POST /reminders — arm a reminder on a message at ISO `remindAt`. */
export function createReminder(options: {
  messageId: string;
  remindAt: string;
  sessionToken?: string;
},): Promise<ChatSettingsResult<SettingsRow>> {
  return call<SettingsRow>("/api/v1/reminders", options.sessionToken, {
    method: "POST",
    body: { messageId: options.messageId, remindAt: options.remindAt, },
  },);
}

/** DELETE /reminders/:id — cancel one of the caller's reminders. */
export function cancelReminder(options: {
  id: string;
  sessionToken?: string;
},): Promise<ChatSettingsResult<SettingsRow>> {
  return call<SettingsRow>(`/api/v1/reminders/${enc(options.id,)}`, options.sessionToken, {
    method: "DELETE",
  },);
}

/** GET /chats/:id/context — context-window token state. */
export function loadContext(options: {
  chatId: string;
  sessionToken?: string;
},): Promise<ChatSettingsResult<SettingsRow>> {
  return call<SettingsRow>(`/api/v1/chats/${enc(options.chatId,)}/context`, options.sessionToken,);
}

/** GET /chats/:id/prompt-sections — section metrics only (no prompt text). */
export function loadPromptSections(options: {
  chatId: string;
  actorId?: string;
  provider?: string;
  modelId?: string;
  action?: string;
  sessionToken?: string;
},): Promise<ChatSettingsResult<SettingsRow>> {
  const query = new URLSearchParams();
  for (const key of ["actorId", "provider", "modelId", "action",] as const) {
    if (options[key] !== undefined) { query.set(key, options[key]!,); }
  }

  const suffix = query.size > 0 ? `?${query.toString()}` : "";
  return call<SettingsRow>(`/api/v1/chats/${enc(options.chatId,)}/prompt-sections${suffix}`, options.sessionToken,);
}

/**
 * GET /chats/:id/prompt-template, reduced to `{ source, length }`.
 * The route returns the full prompt; it is measured here and never propagated.
 */
export async function loadPromptTemplateSummary(options: {
  chatId: string;
  sessionToken?: string;
},): Promise<ChatSettingsResult<PromptTemplateSummary>> {
  const result = await call<SettingsRow>(
    `/api/v1/chats/${enc(options.chatId,)}/prompt-template`,
    options.sessionToken,
  );

  if (!result.ok) { return result; }
  const prompt = result.data.prompt;
  return {
    ok: true,
    data: {
      source: typeof result.data.source === "string" ? result.data.source : "registry",
      length: typeof prompt === "string" ? prompt.length : 0,
    },
  };
}

/** GET /chats/:id/owners — owner user ids. */
export function loadOwners(options: {
  chatId: string;
  sessionToken?: string;
},): Promise<ChatSettingsResult<OwnersListData>> {
  return call<OwnersListData>(`/api/v1/chats/${enc(options.chatId,)}/owners`, options.sessionToken,);
}

/** POST /chats/:id/owners — grant co-ownership. */
export function addOwner(options: {
  chatId: string;
  actorId: string;
  reason?: string;
  sessionToken?: string;
},): Promise<ChatSettingsResult<SettingsRow>> {
  const body: { actorId: string; reason?: string } = { actorId: options.actorId, };
  if (options.reason !== undefined) { body.reason = options.reason; }
  return call<SettingsRow>(`/api/v1/chats/${enc(options.chatId,)}/owners`, options.sessionToken, {
    method: "POST",
    body,
  },);
}

/** DELETE /chats/:id/owners/:userId — remove an owner (`reason` as query). */
export function removeOwner(options: {
  chatId: string;
  userId: string;
  reason?: string;
  sessionToken?: string;
},): Promise<ChatSettingsResult<SettingsRow>> {
  const suffix = options.reason !== undefined ? `?reason=${enc(options.reason,)}` : "";
  return call<SettingsRow>(
    `/api/v1/chats/${enc(options.chatId,)}/owners/${enc(options.userId,)}${suffix}`,
    options.sessionToken,
    { method: "DELETE", },
  );
}

/** POST /chats/:id/transfer-ownership — `confirm: true` is always built in. */
export function transferOwnership(options: {
  chatId: string;
  newOwnerId: string;
  reason?: string;
  sessionToken?: string;
},): Promise<ChatSettingsResult<SettingsRow>> {
  const body: { newOwnerId: string; confirm: true; reason?: string } = {
    newOwnerId: options.newOwnerId,
    confirm: true,
  };

  if (options.reason !== undefined) { body.reason = options.reason; }
  return call<SettingsRow>(`/api/v1/chats/${enc(options.chatId,)}/transfer-ownership`, options.sessionToken, {
    method: "POST",
    body,
  },);
}

/** GET /chats/:id/invites — list invites (route wraps as `{ data }`). */
export function listInvites(options: {
  chatId: string;
  sessionToken?: string;
},): Promise<ChatSettingsResult<SettingsRow[]>> {
  return call<SettingsRow[]>(`/api/v1/chats/${enc(options.chatId,)}/invites`, options.sessionToken,);
}

/** POST /chats/:id/invites — create an invite. */
export function createInvite(options: {
  chatId: string;
  expiresAt?: string;
  maxUses?: number;
  sessionToken?: string;
},): Promise<ChatSettingsResult<SettingsRow>> {
  const body: { expiresAt?: string; maxUses?: number } = {};
  if (options.expiresAt !== undefined) { body.expiresAt = options.expiresAt; }
  if (options.maxUses !== undefined) { body.maxUses = options.maxUses; }
  return call<SettingsRow>(`/api/v1/chats/${enc(options.chatId,)}/invites`, options.sessionToken, {
    method: "POST",
    body,
  },);
}

/** DELETE /chats/:id/invites/:inviteId — revoke (204; mapped to `{ revoked: true }`). */
export async function revokeInvite(options: {
  chatId: string;
  inviteId: string;
  sessionToken?: string;
},): Promise<ChatSettingsResult<{ revoked: true }>> {
  const result = await call<unknown>(
    `/api/v1/chats/${enc(options.chatId,)}/invites/${enc(options.inviteId,)}`,
    options.sessionToken,
    { method: "DELETE", },
  );

  return result.ok ? { ok: true, data: { revoked: true, }, } : result;
}

/** POST /invites/:code/join — redeem an invite code. */
export function joinByCode(options: {
  code: string;
  sessionToken?: string;
},): Promise<ChatSettingsResult<JoinData>> {
  return call<JoinData>(`/api/v1/invites/${enc(options.code,)}/join`, options.sessionToken, {
    method: "POST",
    body: {},
  },);
}

/** GET /backgrounds — background catalog (route wraps as `{ data }`). */
export function listBackgrounds(options: {
  sessionToken?: string;
} = {},): Promise<ChatSettingsResult<SettingsRow[]>> {
  return call<SettingsRow[]>("/api/v1/backgrounds", options.sessionToken,);
}

/** GET /chats/:id/background — the chat's assigned background, if any. */
export function getBackground(options: {
  chatId: string;
  sessionToken?: string;
},): Promise<ChatSettingsResult<SettingsRow | null>> {
  return call<SettingsRow | null>(`/api/v1/chats/${enc(options.chatId,)}/background`, options.sessionToken,);
}

/** POST /chats/:id/background — assign a catalog background to the chat. */
export function setBackground(options: {
  chatId: string;
  backgroundId: string;
  sessionToken?: string;
},): Promise<ChatSettingsResult<SettingsRow>> {
  return call<SettingsRow>(`/api/v1/chats/${enc(options.chatId,)}/background`, options.sessionToken, {
    method: "POST",
    body: { backgroundId: options.backgroundId, },
  },);
}

/** DELETE /chats/:id/background — clear the chat's background assignment. */
export function clearBackground(options: {
  chatId: string;
  sessionToken?: string;
},): Promise<ChatSettingsResult<SettingsRow>> {
  return call<SettingsRow>(`/api/v1/chats/${enc(options.chatId,)}/background`, options.sessionToken, {
    method: "DELETE",
  },);
}
