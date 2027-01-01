// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Owners, invites and invite-redemption handlers for the chat-settings TUI
 * layer, moved verbatim out of `chat-settings-api.ts` with the shared
 * transport imported from `chat-settings-transport.ts` (no import cycle).
 * The public names are re-exported from `chat-settings-api.ts`, so no other
 * caller changes.
 */
import { call, type ChatSettingsResult, enc, type SettingsRow, } from "./chat-settings-transport";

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
