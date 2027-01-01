// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 292
// Cohesive /inspect TUI command surface; its argument parsing and render paths stay together.

/**
 * Read-only `/inspect` digest for the active chat: participants (with
 * initiative), turn-order state and a non-secret settings digest, printed as
 * one system-message block. Every fetch maps to an existing /api/v1 route and
 * each section degrades independently to an `-- unavailable (<reason>)` row —
 * no mutations, no overlay, no new backend surface.
 */
import { safeFetch as _realFetch, } from "../../utils";
import { API_BASE, type CommandDescriptor, } from "./api";
import type { ChatHost, } from "./types";

/** Client-only commands this module adds to the completion/help strip. */
export const INSPECT_COMMANDS: CommandDescriptor[] = [
  { name: "inspect", descriptionKey: "commands.inspect", },
];

/** One row of GET /api/v1/chats/:id/participants (fields read here). */
export interface InspectParticipantRow {
  actor_id: string;
  display_name: string;
  role_in_chat: string;
  talkativity?: string | null;
  initiative?: number | null;
  persona_id?: string | null;
}

/** One slot in the read-only turn-order view. */
interface InspectTurnSlot {
  actor_id: string;
  display_name: string;
  isCurrent: boolean;
  isNext: boolean;
}

/** Payload of GET /api/v1/chats/:id/turn-order (fields read here). */
interface InspectTurnOrderView {
  strategy: string | null;
  currentActorId: string | null;
  nextActorId: string | null;
  order: InspectTurnSlot[];
}

/** Non-secret fields read off GET /api/v1/chats/:id (the chat detail row). */
export interface InspectChatDetail {
  id?: string;
  name?: string;
  type?: string;
  mode?: string;
  turn_strategy?: string | null;
  character_id?: string | null;
  world_id?: string | null;
  template_id?: string | null;
}

/** One generation attempt in GET /api/v1/chats/:id/trace/:messageId (fields read here). */
export interface InspectTraceAttempt {
  modelId?: string | null;
  provider?: string | null;
  status?: string | null;
  generationTimeMs?: number | null;
  errorMessage?: string | null;
  usage?: {
    promptTokens?: number | null;
    completionTokens?: number | null;
    totalTokens?: number | null;
  } | null;
}

/** One aux call in the trace payload (fields read here). */
export interface InspectTraceAuxCall {
  task?: string | null;
  model?: string | null;
  latencyMs?: number | null;
  success?: boolean | null;
}

/** Bounded digest fields read off the trace payload; never a raw dump. */
export interface InspectTraceData {
  targetMessageId?: string;
  attempts?: InspectTraceAttempt[];
  auxTrail?: InspectTraceAuxCall[];
  usage?: {
    cumulative?: {
      promptTokens?: number;
      completionTokens?: number;
      totalTokens?: number;
      attemptsWithUsage?: number;
    } | null;
  } | null;
  layerTrace?: { sections?: unknown[] } | null;
}

/** Result of one inspector API call. */
export type InspectResult<T,> = { ok: true; data: T } | { ok: false; error: string };

let _fetch = _realFetch;

/** Swap the HTTP client (tests only) — mirrors `chat/api.ts setFetch`. */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/** @returns the payload from either `{ data }` or a bare response body. */
function unwrap<T,>(body: unknown,): T {
  return body !== null && typeof body === "object" && !Array.isArray(body,) && "data" in body
    ? (body as { data: T }).data
    : body as T;
}

/** One authenticated JSON call; some routes wrap the payload in `{ data }`. */
async function call<T,>(
  path: string,
  sessionToken: string | undefined,
): Promise<InspectResult<T>> {
  try {
    const result = await _fetch<unknown>(`${API_BASE}${path}`, {
      method: "GET",
      auth: sessionToken ? { sessionToken, } : undefined,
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

/** @returns the chat's participants (display order, incl. initiative). */
function fetchInspectParticipants(
  chatId: string,
  sessionToken: string | undefined,
): Promise<InspectResult<InspectParticipantRow[]>> {
  return call(`/api/v1/chats/${encodeURIComponent(chatId,)}/participants`, sessionToken,);
}

/** @returns the read-only turn-order snapshot, or null when unset. */
function fetchInspectTurnOrder(
  chatId: string,
  sessionToken: string | undefined,
): Promise<InspectResult<{ turnOrder: InspectTurnOrderView | null }>> {
  return call(`/api/v1/chats/${encodeURIComponent(chatId,)}/turn-order`, sessionToken,);
}

/** @returns the non-secret chat detail digest (title, ids, modes). */
function fetchInspectChatDetail(
  chatId: string,
  sessionToken: string | undefined,
): Promise<InspectResult<InspectChatDetail>> {
  return call(`/api/v1/chats/${encodeURIComponent(chatId,)}`, sessionToken,);
}

/** `name: value` row, skipping absent values so the block stays tight. */
function digestRow(name: string, value: string | null | undefined,): string | null {
  return value === null || value === undefined || value === "" ? null : `${name}: ${value}`;
}

/** Render the participants section; initiative inline where the row carries it. */
function formatInspectParticipants(people: InspectParticipantRow[],): string {
  if (people.length === 0) {
    return "-- participants: (none)";
  }

  const rows = people.map((p,) => {
    const bits = [p.role_in_chat,];
    if (p.initiative !== undefined && p.initiative !== null) { bits.push(`initiative ${p.initiative}`,); }
    if (p.talkativity) { bits.push(`talkativity ${p.talkativity}`,); }
    if (p.persona_id) { bits.push(`persona ${p.persona_id}`,); }
    return `-- ${p.display_name} (${p.actor_id}) — ${bits.join(", ",)}`;
  },);

  return [`-- participants:`, ...rows,].join("\n",);
}

/** Render the turn-order section for a (possibly absent) snapshot. */
function formatInspectTurnOrder(order: InspectTurnOrderView | null,): string {
  if (order === null) {
    return "-- turn order: (not set)";
  }

  const current = order.order.find((slot,) => slot.isCurrent)?.display_name ?? "(none)";
  const next = order.order.find((slot,) => slot.isNext)?.display_name ?? "(none)";
  const slots = order.order.map((slot,) =>
    `${slot.isCurrent ? "*" : slot.isNext ? ">" : " "} ${slot.display_name} (${slot.actor_id})`
  );

  return [`-- turn order: ${order.strategy ?? "default"} | now: ${current} | next: ${next}`, ...slots,].join(
    "\n",
  );
}

/** Render the non-secret settings digest from the chat detail row. */
function formatInspectSettings(detail: InspectChatDetail,): string {
  const rows = [
    digestRow("title", detail.name,),
    digestRow("type", detail.type,),
    digestRow("mode", detail.mode,),
    digestRow("turn strategy", detail.turn_strategy,),
    digestRow("character", detail.character_id,),
    digestRow("world", detail.world_id,),
    digestRow("template", detail.template_id,),
    digestRow("chat id", detail.id,),
  ].filter((row,): row is string => row !== null);

  return rows.length > 0
    ? [`-- settings:`, ...rows,].join("\n",)
    : "-- settings: (no fields reported)";
}

/** Cap on attempt/aux rows in the trace digest; the block stays bounded. */
const TRACE_MAX_ROWS = 10;

/** @returns the bounded turn trace for one message (owner/admin only server-side). */
function fetchInspectTrace(
  chatId: string,
  messageId: string,
  sessionToken: string | undefined,
): Promise<InspectResult<InspectTraceData>> {
  return call(
    `/api/v1/chats/${encodeURIComponent(chatId,)}/trace/${encodeURIComponent(messageId,)}`,
    sessionToken,
  );
}

/** `p/c/t` token triple for one attempt, or `no usage` when unreported. */
function traceUsageBits(usage: InspectTraceAttempt["usage"],): string {
  const prompt = usage?.promptTokens;
  const completion = usage?.completionTokens;
  const total = usage?.totalTokens;
  if (prompt == null && completion == null && total == null) {
    return "no usage";
  }

  return `p${prompt ?? "?"}/c${completion ?? "?"}/t${total ?? "?"}`;
}

/**
 * Render the bounded trace digest: per-attempt model/provider/status/usage/
 * ms/errors, cumulative usage, layer count only, and aux task/model/ms/ok.
 * No raw payload dump; rows are capped at `TRACE_MAX_ROWS` per section.
 */
function formatInspectTrace(trace: InspectTraceData, messageId: string,): string {
  const lines = [`-- trace ${messageId}:`,];
  const attempts = trace.attempts ?? [];
  if (attempts.length === 0) {
    lines.push("attempts: (none)",);
  }

  attempts.slice(0, TRACE_MAX_ROWS,).forEach((attempt, index,) => {
    const bits = [
      attempt.modelId ?? "?",
      attempt.provider ?? "?",
      attempt.status ?? "?",
      traceUsageBits(attempt.usage,),
    ];

    if (attempt.generationTimeMs !== null && attempt.generationTimeMs !== undefined) {
      bits.push(`${attempt.generationTimeMs}ms`,);
    }

    if (attempt.errorMessage) {
      bits.push(`error: ${attempt.errorMessage.slice(0, 120,)}`,);
    }

    lines.push(`attempt ${index + 1}: ${bits.join(" · ",)}`,);
  },);

  if (attempts.length > TRACE_MAX_ROWS) {
    lines.push(`attempts truncated: showing ${TRACE_MAX_ROWS} of ${attempts.length}`,);
  }

  const cumulative = trace.usage?.cumulative;
  lines.push(
    cumulative
      ? `cumulative usage: prompt ${cumulative.promptTokens ?? "?"} / completion ${
        cumulative.completionTokens ?? "?"
      } / total ${cumulative.totalTokens ?? "?"} across ${cumulative.attemptsWithUsage ?? "?"} attempt(s)`
      : "cumulative usage: (none reported)",
  );

  lines.push(`layers: ${trace.layerTrace?.sections?.length ?? 0} section(s)`,);

  const aux = trace.auxTrail ?? [];
  aux.slice(0, TRACE_MAX_ROWS,).forEach((call,) => {
    lines.push(
      `aux ${call.task ?? "?"} · ${call.model ?? "?"} · ${call.latencyMs ?? "?"}ms · ${
        call.success === false ? "failed" : "ok"
      }`,
    );
  },);

  if (aux.length > TRACE_MAX_ROWS) {
    lines.push(`aux truncated: showing ${TRACE_MAX_ROWS} of ${aux.length}`,);
  }

  return lines.join("\n",);
}

/**
 * `/inspect trace` flow: print the bounded digest as one system message;
 * a 403 degrades to a plain owner/admin-only row. Never throws.
 */
async function dispatchInspectTrace(host: ChatHost, chatId: string, messageId: string,): Promise<void> {
  const result = await fetchInspectTrace(chatId, messageId, host.sessionToken,);
  host.addMessage({
    id: crypto.randomUUID(),
    role: "system",
    content: result.ok
      ? formatInspectTrace(result.data, messageId,)
      : result.error.includes("403",)
      ? `-- trace ${messageId}: owner/admin only`
      : `-- trace ${messageId}: unavailable (${result.error})`,
  },);
}

/** Flatten one allSettled outcome into an `InspectResult`. */
function flatten<T,>(outcome: PromiseSettledResult<InspectResult<T>>,): InspectResult<T> {
  return outcome.status === "fulfilled"
    ? outcome.value
    : { ok: false, error: outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason,), };
}

/**
 * Dispatch `/inspect`: fetch participants, turn order and chat detail in
 * parallel (one `Promise.allSettled` round) and print the combined read-only
 * digest as one system message. Never throws; every failure degrades to a row.
 * @param host - chat widget host (chat id, token, transcript sinks)
 * @param text - trimmed input starting with `/`
 * @returns true when the text was this command
 */
export async function dispatchInspectCommand(host: ChatHost, text: string,): Promise<boolean> {
  const [name, ...rest] = text.split(/\s+/,);
  if (name !== "/inspect") {
    return false;
  }

  if (!host.chatId) {
    host.showError("No active chat. Create or select a chat first.",);
    return true;
  }

  // `/inspect trace [messageId]` is the one accepted subcommand form;
  // anything else must not be sent to the LLM.
  if (rest.length > 0) {
    const [sub, arg, extra,] = rest;
    if (sub !== "trace" || extra !== undefined) {
      host.showError("Usage: /inspect [trace [messageId]]",);
      return true;
    }

    // Default target mirrors message-tools-commands: selected, else last.
    const messageId = arg ?? host.selectedMessageId ?? host.messages.at(-1,)?.id;
    if (!messageId) {
      host.showError("Usage: /inspect trace [messageId] — no message selected",);
      return true;
    }

    await dispatchInspectTrace(host, host.chatId, messageId,);
    return true;
  }

  const chatId = host.chatId;
  const [people, order, detail,] = await Promise.allSettled([
    fetchInspectParticipants(chatId, host.sessionToken,),
    fetchInspectTurnOrder(chatId, host.sessionToken,),
    fetchInspectChatDetail(chatId, host.sessionToken,),
  ],);

  const peopleResult = flatten(people,);
  const orderResult = flatten(order,);
  const detailResult = flatten(detail,);

  const sections: string[] = [
    `Chat inspection — ${chatId}`,
    peopleResult.ok
      ? formatInspectParticipants(peopleResult.data,)
      : `-- participants: -- unavailable (${peopleResult.error})`,
    orderResult.ok
      ? formatInspectTurnOrder(orderResult.data.turnOrder,)
      : `-- turn order: -- unavailable (${orderResult.error})`,
    detailResult.ok
      ? formatInspectSettings(detailResult.data,)
      : `-- settings: -- unavailable (${detailResult.error})`,
  ];

  host.addMessage({
    id: crypto.randomUUID(),
    role: "system",
    content: sections.join("\n",),
  },);

  return true;
}
