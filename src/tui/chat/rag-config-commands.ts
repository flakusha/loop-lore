// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TUI command surface for RAG administration: `/rag-config` shows the query
 * surface metadata (GET /api/v1/rag/config — read-only; there is no config
 * write route), `/rag-docs [worldId]` lists document metadata for the
 * current chat scope (or a world), and `/rag-reindex <id>` re-embeds one
 * document (POST /api/v1/rag/documents/:id/reindex, scope-gated server-side).
 */
import { safeFetch as _realFetch, } from "../../utils";
import { API_BASE, type CommandDescriptor, } from "./api";
import type { ChatHost, } from "./types";

/** Client-only commands this module adds to the completion/help strip. */
export const RAG_COMMANDS: CommandDescriptor[] = [
  { name: "rag-config", descriptionKey: "commands.rag-config", },
  { name: "rag-docs", descriptionKey: "commands.rag-docs", },
  { name: "rag-reindex", descriptionKey: "commands.rag-reindex", },
];

/** Result of one RAG API call. */
export type RagResult<T,> = { ok: true; data: T } | { ok: false; error: string };

let _fetch = _realFetch;

/** Swap the HTTP client (tests only) — mirrors `chat/api.ts setFetch`. */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/** One authenticated JSON call; routes return either `{ data }` or a bare body. */
async function call<T,>(
  path: string,
  sessionToken: string | undefined,
  init: { method?: string } = {},
): Promise<RagResult<T>> {
  try {
    const result = await _fetch<unknown>(`${API_BASE}${path}`, {
      method: init.method ?? "GET",
      auth: sessionToken ? { sessionToken, } : undefined,
      handle401: false,
    },);

    if (!result.ok) {
      return {
        ok: false,
        error: result.status !== undefined ? `HTTP ${result.status}` : result.error.message,
      };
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

/** GET /rag/config success body (surface metadata, no secrets). */
export interface RagConfig {
  topK: { default: number; max: number };
  queryRateLimit: { windowMs: number; maxRequests: number };
}

/** One metadata row of GET /rag/documents. */
export interface RagDocumentRow {
  id: string;
  title?: string;
  sourceKind?: string;
  status?: string;
  chunkCount?: number;
}

/** POST /rag/documents/:id/reindex success body. */
export interface RagReindexResult {
  documentId: string;
  status: string;
  chunks: number;
  embeddingIds: string[];
}

/** Fetch the RAG query surface metadata. */
export function getRagConfig(
  sessionToken: string | undefined,
): Promise<RagResult<RagConfig>> {
  return call("/api/v1/rag/config", sessionToken,);
}

/** List RAG document metadata for one scope (chat wins over world server-side). */
export function listRagDocuments(
  scope: { chatId: string } | { worldId: string },
  sessionToken: string | undefined,
): Promise<RagResult<RagDocumentRow[]>> {
  const [key, raw,] = "chatId" in scope
    ? ["chatId", scope.chatId,] as const
    : ["worldId", scope.worldId,] as const;

  const value = encodeURIComponent(raw,);
  return call(`/api/v1/rag/documents?${key}=${value}&page=1&pageSize=20`, sessionToken,);
}

/** Re-embed one document's stored chunks with the current embedding model. */
export function reindexRagDocument(
  documentId: string,
  sessionToken: string | undefined,
): Promise<RagResult<RagReindexResult>> {
  return call(
    `/api/v1/rag/documents/${encodeURIComponent(documentId,)}/reindex`,
    sessionToken,
    { method: "POST", },
  );
}

/** Print one system line in the transcript. */
function status(host: ChatHost, content: string,): void {
  host.addMessage({ id: crypto.randomUUID(), role: "system", content, },);
}

/**
 * Dispatch RAG slash commands. Returns false for unowned commands.
 * @param host - chat widget host
 * @param text - trimmed input starting with `/`
 */
export async function dispatchRagCommand(
  host: ChatHost,
  text: string,
): Promise<boolean> {
  const [cmd, ...rest] = text.split(/\s+/,);
  if (cmd !== "/rag-config" && cmd !== "/rag-docs" && cmd !== "/rag-reindex") { return false; }

  const arg = rest.join(" ",).trim();

  if (cmd === "/rag-config") {
    if (arg) {
      host.showError("Usage: /rag-config — show RAG query limits (read-only)",);
      return true;
    }

    const result = await getRagConfig(host.sessionToken,);
    if (!result.ok) {
      host.showError(`RAG config failed: ${result.error}`,);
      return true;
    }

    status(
      host,
      `RAG topK default ${result.data.topK.default} (max ${result.data.topK.max}); ` +
        `query limit ${result.data.queryRateLimit.maxRequests} per ${result.data.queryRateLimit.windowMs}ms.`,
    );

    return true;
  }

  if (cmd === "/rag-docs") {
    const scope = arg
      ? { worldId: arg, }
      : host.chatId
      ? { chatId: host.chatId, }
      : null;

    if (!scope) {
      host.showError("Usage: /rag-docs [worldId] — list RAG documents for this chat or a world",);
      return true;
    }

    const result = await listRagDocuments(scope, host.sessionToken,);
    if (!result.ok) {
      host.showError(`RAG documents failed: ${result.error}`,);
      return true;
    }

    const rows = result.data;
    status(
      host,
      rows.length > 0
        ? rows.map((row,) =>
          `${row.id}  ${row.title ?? row.sourceKind ?? ""}  [${row.status ?? "?"}] chunks=${row.chunkCount ?? "?"}`
        ).join("\n",)
        : "(no RAG documents in this scope)",
    );

    return true;
  }

  if (!arg || /\s/.test(arg,)) {
    host.showError("Usage: /rag-reindex <document-id>",);
    return true;
  }

  const result = await reindexRagDocument(arg, host.sessionToken,);
  if (!result.ok) {
    host.showError(`RAG reindex failed: ${result.error}`,);
    return true;
  }

  status(
    host,
    `Reindexed ${result.data.documentId}: ${result.data.chunks} chunks (${result.data.embeddingIds.length} embeddings, status ${result.data.status}).`,
  );

  return true;
}
