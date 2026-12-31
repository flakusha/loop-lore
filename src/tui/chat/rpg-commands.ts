// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 500

/**
 * TUI command surface for read-first RPG slices: `/quests` (world quest list
 * + accept/progress mutations), `/professions` and `/skills` (the active
 * character's progression). Stateless like `/chars`: every dispatch re-fetches
 * the quest page it numbers, so no selection cache can drift between calls.
 */
import { safeFetch as _realFetch, } from "../../utils";
import { parseIntOr, } from "../../utils/parse-number";
import { API_BASE, type CommandDescriptor, } from "./api";
import type { ChatHost, } from "./types";

/** Client-only commands this module adds to the completion/help strip. */
export const RPG_COMMANDS: CommandDescriptor[] = [
  { name: "quests", descriptionKey: "commands.quests", },
  { name: "quest", descriptionKey: "commands.quest", },
  { name: "professions", descriptionKey: "commands.professions", },
  { name: "skills", descriptionKey: "commands.skills", },
];

/** Result of one RPG API call. */
export type RpgResult<T,> = { ok: true; data: T } | { ok: false; error: string };

let _fetch = _realFetch;

/** Swap the HTTP client (tests only) — mirrors `chat/api.ts setFetch`. */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/** @returns the payload from either `{ data }` or a bare response body. */
function unwrap<T,>(body: unknown,): T | undefined {
  if (body !== null && typeof body === "object" && !Array.isArray(body,) && "data" in body) {
    const data: unknown = (body as { data: unknown }).data;
    return data as T;
  }

  return body as T | undefined;
}

/** One authenticated JSON call returning the raw response body. */
async function call<T,>(
  path: string,
  sessionToken: string | undefined,
  init: { method?: string; body?: unknown } = {},
): Promise<RpgResult<T>> {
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

    return { ok: true, data: result.data as T, };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }
}

/** One quest row of GET /worlds/:worldId/quests (fields read here). */
export interface QuestRow {
  id: string;
  name: string;
  status: string;
  category: string;
  progress: number;
  target: number;
}

/** Envelope of the paginated world quest list. */
export interface QuestList {
  data: QuestRow[];
  total: number;
}

/** One profession row of GET /rpg/professions/actors/:actorId (camelCase service shape). */
export interface ProfessionRow {
  discipline: string;
  level: number;
  experience: number;
  title: string;
}

/** One skill row of GET /rpg/skills/actors/:actorId (camelCase service shape). */
export interface SkillRow {
  name: string;
  category: string;
  level: number;
  xp: number;
  proficiency: string;
  isLocked: boolean;
}

/** One participant row of GET /chats/:id/participants (fields read here). */
interface ParticipantRow {
  actor_id: string;
  display_name: string;
  impersonate_actor_id?: string | null;
}

/** Narrowed chat row of GET /chats/:id (fields read here). */
interface ChatRow {
  world_id?: string | null;
}

/** Entry of POST /quests/:id/progress (fields read here). */
interface ProgressEntry {
  questName: string;
  newProgress: number;
  target: number;
  completed: boolean;
}

/** Result of POST /quests/:id/accept. */
interface AcceptResult {
  quest: { name: string };
  accepted: boolean;
}

/** @returns the chat's world id, or null when the chat has no world. */
export async function getChatWorldId(
  chatId: string,
  sessionToken: string | undefined,
): Promise<RpgResult<string | null>> {
  const result = await call<ChatRow>(`/api/v1/chats/${encodeURIComponent(chatId,)}`, sessionToken,);
  if (!result.ok) { return result; }
  return { ok: true, data: result.data.world_id ?? null, };
}

/** @returns the chat's participants in the server's display order. */
async function listParticipants(
  chatId: string,
  sessionToken: string | undefined,
): Promise<RpgResult<ParticipantRow[]>> {
  const result = await call<unknown>(`/api/v1/chats/${encodeURIComponent(chatId,)}/participants`, sessionToken,);
  if (!result.ok) { return result; }
  return { ok: true, data: unwrap<ParticipantRow[]>(result.data,) ?? [], };
}

/**
 * Resolve the actor the chat is speaking as: the impersonated participant when
 * one is set, else the first participant.
 * @returns the actor id, or null when the chat has no participants
 */
export async function resolveChatActorId(
  chatId: string,
  sessionToken: string | undefined,
): Promise<RpgResult<string | null>> {
  const people = await listParticipants(chatId, sessionToken,);
  if (!people.ok) { return people; }

  const impersonated = people.data.find((p,) => typeof p.impersonate_actor_id === "string");
  if (impersonated?.impersonate_actor_id) {
    return { ok: true, data: impersonated.impersonate_actor_id, };
  }

  return { ok: true, data: people.data[0]?.actor_id ?? null, };
}

/** @returns the world quest page for the chat's world. */
export function listQuests(
  worldId: string,
  sessionToken: string | undefined,
): Promise<RpgResult<QuestList>> {
  return call<QuestList>(
    `/api/v1/worlds/${encodeURIComponent(worldId,)}/quests?page=1&pageSize=50`,
    sessionToken,
  );
}

/** Accept a quest on behalf of the chat's actor (idempotent when already active). */
export function acceptQuest(
  questId: string,
  assigneeActorId: string | undefined,
  sessionToken: string | undefined,
): Promise<RpgResult<AcceptResult>> {
  return call<AcceptResult>(`/api/v1/quests/${encodeURIComponent(questId,)}/accept`, sessionToken, {
    method: "POST",
    body: assigneeActorId === undefined ? undefined : { assigneeActorId, },
  },);
}

/** Advance a quest's per-chat progress by `delta`. */
export function progressQuest(
  questId: string,
  delta: number,
  chatId: string,
  sessionToken: string | undefined,
): Promise<RpgResult<ProgressEntry>> {
  return call<ProgressEntry>(`/api/v1/quests/${encodeURIComponent(questId,)}/progress`, sessionToken, {
    method: "POST",
    body: { delta, chatId, },
  },);
}

/** @returns the actor's professions, optionally scoped to a world. */
export async function listActorProfessions(
  actorId: string,
  worldId: string | null,
  sessionToken: string | undefined,
): Promise<RpgResult<ProfessionRow[]>> {
  const query = worldId === null ? "" : `?worldId=${encodeURIComponent(worldId,)}`;
  const result = await call<unknown>(
    `/api/v1/rpg/professions/actors/${encodeURIComponent(actorId,)}${query}`,
    sessionToken,
  );

  if (!result.ok) { return result; }
  const body = unwrap<{ professions?: ProfessionRow[] }>(result.data,);
  return { ok: true, data: Array.isArray(body,) ? body : body?.professions ?? [], };
}

/** @returns the actor's skills, optionally scoped to a world. */
export async function listActorSkills(
  actorId: string,
  worldId: string | null,
  sessionToken: string | undefined,
): Promise<RpgResult<SkillRow[]>> {
  const query = worldId === null ? "" : `?worldId=${encodeURIComponent(worldId,)}`;
  const result = await call<unknown>(
    `/api/v1/rpg/skills/actors/${encodeURIComponent(actorId,)}${query}`,
    sessionToken,
  );

  if (!result.ok) { return result; }
  const body = unwrap<{ skills?: SkillRow[] }>(result.data,);
  return { ok: true, data: Array.isArray(body,) ? body : body?.skills ?? [], };
}

/** Render quest rows as numbered lines. */
function questLines(rows: QuestRow[],): string[] {
  return rows.map((row,) =>
    `${row.status} ${row.name} — ${row.progress}/${row.target} [${row.category}] (${row.id.slice(0, 8,)})`
  );
}

/** Print one system line in the transcript. */
function status(host: ChatHost, content: string,): void {
  host.addMessage({ id: crypto.randomUUID(), role: "system", content, },);
}

/**
 * Dispatch RPG slash commands. Returns false for unowned commands.
 * @param host - chat widget host
 * @param text - trimmed input starting with `/`
 */
export async function dispatchRpgCommand(host: ChatHost, text: string,): Promise<boolean> {
  const [cmd, ...rest] = text.split(/\s+/,);
  if (cmd !== "/quests" && cmd !== "/quest" && cmd !== "/professions" && cmd !== "/skills") {
    return false;
  }

  const chatId = host.chatId;
  if (!chatId) {
    host.showError("RPG commands need an active chat.",);
    return true;
  }

  // Unknown subcommands must fail before any fetch and never fall through to
  // the message send path: /quests owns only accept|progress, the other RPG
  // commands take no subcommand at all.
  const arg = rest.join(" ",).trim();
  const sub = arg.split(/\s+/,)[0] ?? "";
  if (cmd === "/quests" || cmd === "/quest") {
    if (arg !== "" && sub !== "accept" && sub !== "progress") {
      host.showError("Usage: /quests accept <n> | /quests progress <n> [delta]",);
      return true;
    }
  } else if (arg !== "") {
    host.showError(`Usage: ${cmd}`,);
    return true;
  }

  const chat = await getChatWorldId(chatId, host.sessionToken,);
  if (!chat.ok) {
    host.showError(`RPG failed: ${chat.error}`,);
    return true;
  }

  const worldId = chat.data;

  if (cmd === "/quests" || cmd === "/quest") {
    return dispatchQuests(host, arg, worldId, chatId,);
  }

  const actor = await resolveChatActorId(chatId, host.sessionToken,);
  if (!actor.ok) {
    host.showError(`RPG failed: ${actor.error}`,);
    return true;
  }

  if (actor.data === null) {
    host.showError("No character in this chat.",);
    return true;
  }

  if (cmd === "/professions") {
    const professions = await listActorProfessions(actor.data, worldId, host.sessionToken,);
    if (!professions.ok) {
      host.showError(`Professions failed: ${professions.error}`,);
      return true;
    }

    const rows = professions.data.map((p,) => `${p.discipline} — ${p.title}, level ${p.level} (${p.experience} xp)`);
    status(
      host,
      rows.length > 0
        ? `Professions:\n${rows.map((row, index,) => `${index + 1}. ${row}`).join("\n",)}`
        : "No professions for this character.",
    );

    return true;
  }

  const skills = await listActorSkills(actor.data, worldId, host.sessionToken,);
  if (!skills.ok) {
    host.showError(`Skills failed: ${skills.error}`,);
    return true;
  }

  const byCategory = new Map<string, number>();
  for (const skill of skills.data) {
    byCategory.set(skill.category, (byCategory.get(skill.category,) ?? 0) + 1,);
  }

  const summary = [...byCategory.entries(),].map(([category, count,],) => `${category}: ${count}`).join(", ",);
  const rows = skills.data.map((s,) =>
    `${s.isLocked ? "[locked] " : ""}${s.name} — ${s.proficiency}, level ${s.level} (${s.xp} xp) [${s.category}]`
  );

  status(
    host,
    rows.length > 0
      ? `Skills (${summary}):\n${rows.map((row, index,) => `${index + 1}. ${row}`).join("\n",)}`
      : "No skills for this character.",
  );

  return true;
}

/** `/quests` list and `/quests accept|progress <n>` mutations. */
async function dispatchQuests(
  host: ChatHost,
  arg: string,
  worldId: string | null,
  chatId: string,
): Promise<boolean> {
  if (!worldId) {
    host.showError("Quests require a chat with a world.",);
    return true;
  }

  const listed = await listQuests(worldId, host.sessionToken,);
  if (!listed.ok) {
    host.showError(`Quests failed: ${listed.error}`,);
    return true;
  }

  const rows = listed.data.data ?? [];
  if (arg === "") {
    const lines = questLines(rows,);
    status(
      host,
      lines.length > 0
        ? `Quests:\n${
          lines.map((line, index,) => `${index + 1}. ${line}`).join("\n",)
        }\n/quests accept <n> | /quests progress <n> [delta]`
        : "No quests in this world.",
    );

    return true;
  }

  const [verb, indexToken, deltaToken,] = arg.split(/\s+/,);
  const index = parseIntOr(indexToken ?? "", 0,) - 1;
  const quest = rows[index];
  if ((verb !== "accept" && verb !== "progress") || quest === undefined) {
    host.showError("Usage: /quests accept <n> | /quests progress <n> [delta]",);
    return true;
  }

  if (verb === "accept") {
    const actor = await resolveChatActorId(chatId, host.sessionToken,);
    const accepted = await acceptQuest(quest.id, actor.ok ? actor.data ?? undefined : undefined, host.sessionToken,);
    if (!accepted.ok) {
      host.showError(`Accept failed: ${accepted.error}`,);
      return true;
    }

    status(
      host,
      accepted.data.accepted
        ? `Quest accepted: ${accepted.data.quest.name}`
        : `Quest already active: ${accepted.data.quest.name}`,
    );

    return true;
  }

  const delta = parseIntOr(deltaToken ?? "1", 1,);
  const progressed = await progressQuest(quest.id, delta, chatId, host.sessionToken,);
  if (!progressed.ok) {
    host.showError(`Progress failed: ${progressed.error}`,);
    return true;
  }

  status(
    host,
    progressed.data.completed
      ? `Quest complete: ${progressed.data.questName}`
      : `${progressed.data.questName}: ${progressed.data.newProgress}/${progressed.data.target}`,
  );

  return true;
}
