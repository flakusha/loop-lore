// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * `/inspect trace` cluster for the read-only chat inspector, moved verbatim
 * out of `inspect-commands.ts` so both files stay under the size budget:
 * the trace payload types, the module transport seam (`setFetch`/`call`)
 * and the trace fetch/format/flow. The public names are re-exported from
 * `inspect-commands.ts`, so no caller changes.
 */
import { safeFetch as _realFetch, } from "../../utils";
import { API_BASE, } from "./api";
import type { ChatHost, } from "./types";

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
export async function call<T,>(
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
export async function dispatchInspectTrace(host: ChatHost, chatId: string, messageId: string,): Promise<void> {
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
