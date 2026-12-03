// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TUI callers for the shipped chat-branch / party-split / side-channel routes.
 *
 * Every payload here is transcribed from the route validators, not guessed:
 * `src/routes/chats/branches.ts` (fork body `{ messageId, name? }`, list query
 * `limit`/`cursor`, PATCH `active-branch` body `{ branchId }`),
 * `branch-crud.ts` (merge body `{ intoBranchId? }`), `split.ts` (split
 * `{ branches: [{ name?, locationId, actorIds }] }`, reunite
 * `{ secondaryChatId }`) and `side-channels.ts` (GET/POST `side`, which answer
 * a bare payload rather than the branch routes' `{ data }` envelope).
 * No new backend endpoint is involved.
 */
import { safeFetch as _realFetch, } from "../../utils";
import { API_BASE, } from "./api";

/** One branch row as returned by the keyset-paginated list route. */
export interface BranchRow {
  id: string;
  name: string;
  isActive: boolean;
  messageCount: number;
  lastActivity: string | null;
}

/** Envelope payload of GET /api/v1/chats/:id/branches. */
export interface BranchListData {
  branches: BranchRow[];
  nextCursor: string | null;
}

/** Payload of the fork route. */
export interface ForkData {
  branch: { id: string; name: string };
  messagePath: string[];
}

/** Payload of the branch merge route. */
export interface MergeData {
  sourceBranchId: string;
  targetBranchId: string;
  movedMessageIds: string[];
}

/** One chat produced by POST /api/v1/chats/:id/split. */
export interface SplitRow {
  chatId: string;
  locationId: string;
  participantCount: number;
}

/** Payload of the split route. */
export interface SplitData {
  branches: SplitRow[];
  splitNarration: string;
}

/** Payload of the reunite route. */
export interface ReuniteData {
  mergedMessageCount: number;
  reunionNarration: string;
}

/** Payload of PATCH /api/v1/chats/:id/active-branch. */
export interface SwitchBranchData {
  ok: true;
  chatId: string;
  activeBranchId: string;
}

/** One row of GET /api/v1/chats/:id/side (fields rendered by the TUI). */
export interface SideChannelRow {
  id: string;
  name: string;
  type: string;
  mode: string;
  created_by: string;
  world_id: string | null;
  created_at: string;
  updated_at: string;
}

/** GET /api/v1/chats/:id/side answers a bare payload, not `{ data }`. */
export interface SideChannelListData {
  sideChannels: SideChannelRow[];
}

/** POST /api/v1/chats/:id/side answers the new child chat id. */
export interface SideChannelCreateData {
  id: string;
}

/** Result of any branch command. */
export type BranchResult<T,> = { ok: true; data: T } | { ok: false; error: string };

let _fetch = _realFetch;

/** Swap the HTTP client (tests only). */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/** One authenticated JSON call; branch verbs answer `{ data }`, side verbs a bare payload. */
async function call<T,>(
  path: string,
  sessionToken: string | undefined,
  init: { method?: string; body?: unknown; bare?: boolean } = {},
): Promise<BranchResult<T>> {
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

    const payload: unknown = result.data;
    if (init.bare) {
      // Side routes answer a bare object; only the branch routes wrap in `{ data }`.
      const body = payload as T;
      return { ok: true, data: body, };
    }

    if (payload === null || typeof payload !== "object" || !("data" in payload)) {
      return { ok: false, error: "Malformed response envelope", };
    }

    const body = payload.data as T;
    return { ok: true, data: body, };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }
}

/** List a chat's branches, optionally from a previous `nextCursor`. */
export function listBranches(options: {
  chatId: string;
  sessionToken?: string;
  limit?: number;
  cursor?: string;
},): Promise<BranchResult<BranchListData>> {
  const query = new URLSearchParams();
  if (options.limit !== undefined) { query.set("limit", String(options.limit,),); }
  if (options.cursor !== undefined) { query.set("cursor", options.cursor,); }
  const suffix = query.size > 0 ? `?${query.toString()}` : "";
  return call<BranchListData>(
    `/api/v1/chats/${encodeURIComponent(options.chatId,)}/branches${suffix}`,
    options.sessionToken,
  );
}

/** Create (fork) a branch at a message. `name` is omitted when not supplied. */
export function createBranch(options: {
  chatId: string;
  messageId: string;
  name?: string;
  sessionToken?: string;
},): Promise<BranchResult<ForkData>> {
  const body: { messageId: string; name?: string } = { messageId: options.messageId, };
  if (options.name !== undefined) { body.name = options.name; }
  return call<ForkData>(
    `/api/v1/chats/${encodeURIComponent(options.chatId,)}/branches`,
    options.sessionToken,
    { method: "POST", body, },
  );
}

/** Merge a branch. A bare `{}` body means "into the active branch". */
export function mergeBranch(options: {
  chatId: string;
  branchId: string;
  intoBranchId?: string;
  sessionToken?: string;
},): Promise<BranchResult<MergeData>> {
  const chat = encodeURIComponent(options.chatId,);
  const branch = encodeURIComponent(options.branchId,);
  const body: { intoBranchId?: string } = {};
  if (options.intoBranchId !== undefined) { body.intoBranchId = options.intoBranchId; }
  return call<MergeData>(
    `/api/v1/chats/${chat}/branches/${branch}/merge`,
    options.sessionToken,
    { method: "POST", body, },
  );
}

/** Split the active chat into one chat per branch descriptor. */
export function splitChat(options: {
  chatId: string;
  branches: { name?: string; locationId: string; actorIds: string[] }[];
  sessionToken?: string;
},): Promise<BranchResult<SplitData>> {
  return call<SplitData>(
    `/api/v1/chats/${encodeURIComponent(options.chatId,)}/split`,
    options.sessionToken,
    { method: "POST", body: { branches: options.branches, }, },
  );
}

/** Reunite a secondary chat into the active (primary) chat. */
export function reuniteChats(options: {
  chatId: string;
  secondaryChatId: string;
  sessionToken?: string;
},): Promise<BranchResult<ReuniteData>> {
  return call<ReuniteData>(
    `/api/v1/chats/${encodeURIComponent(options.chatId,)}/reunite`,
    options.sessionToken,
    { method: "POST", body: { secondaryChatId: options.secondaryChatId, }, },
  );
}

/** Switch the chat's active branch. */
export function switchActiveBranch(options: {
  chatId: string;
  branchId: string;
  sessionToken?: string;
},): Promise<BranchResult<SwitchBranchData>> {
  return call<SwitchBranchData>(
    `/api/v1/chats/${encodeURIComponent(options.chatId,)}/active-branch`,
    options.sessionToken,
    { method: "PATCH", body: { branchId: options.branchId, }, },
  );
}

/** List a chat's side channels. */
export function listSideChannels(options: {
  chatId: string;
  sessionToken?: string;
},): Promise<BranchResult<SideChannelListData>> {
  return call<SideChannelListData>(
    `/api/v1/chats/${encodeURIComponent(options.chatId,)}/side`,
    options.sessionToken,
    { bare: true, },
  );
}

/** Create a side channel. `name` is omitted when not supplied. */
export function createSideChannel(options: {
  chatId: string;
  name?: string;
  sessionToken?: string;
},): Promise<BranchResult<SideChannelCreateData>> {
  const body: { name?: string } = {};
  if (options.name !== undefined) { body.name = options.name; }
  return call<SideChannelCreateData>(
    `/api/v1/chats/${encodeURIComponent(options.chatId,)}/side`,
    options.sessionToken,
    { method: "POST", body, bare: true, },
  );
}
