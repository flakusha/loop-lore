// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 390
// One API client surface for the TUI chat widgets: request shaping, envelope
// parsing and the stale-chat guards all read the same page/pagination contract.
import type { CommandValveSpec, } from "../../assistant/commands/valves";
import { jsonParseOr, safeFetch as _realFetch, safeJsonStringify, } from "../../utils";
import { getApiBase, resolveApiBase, } from "../../utils/api-base";
import { openSendStream, } from "./stream";
import type { ChatHost, ChatMessage, } from "./types";

/** Live binding: every TUI importer follows the base repointed after autostart. */
// eslint-disable-next-line import/no-mutable-exports -- one live binding, no getter fan-out across modules
export let API_BASE = getApiBase();

/** Repoint every TUI importer after local autostart resolves. */
export function setApiBase(base: string,): void {
  API_BASE = base;
}

/** One row of GET /api/v1/commands, narrowed to what the TUI renders. */
export interface CommandDescriptor {
  name: string;
  descriptionKey: string;
  /** Minimum participant role, when the registry pins one (display-only). */
  requiredRole?: string;
  /** Declared named-argument valves (display summary), when the command declares any. */
  valves?: CommandValveSpec[];
}

/** Envelope shape returned by GET /api/v1/commands. */
export interface CommandsEnvelope {
  data: CommandDescriptor[];
}

/** Result of a command-registry fetch, mirroring the harness API module. */
export type CommandListResult =
  | { ok: true; data: CommandDescriptor[] }
  | { ok: false; error: string };

let _fetch = _realFetch;

/** Swap the HTTP client (tests only) — mirrors the seam in `harness/api.ts`.
 * @param fn - replacement for the real `safeFetch`
 */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/** Attachment descriptor for a message send, mirroring `MessageCreateBody`. */
export interface MessageAttachment {
  assetId: string;
}

/** Pull the stable reason out of an error envelope (any carrier). */
export function failureReason(
  payload: { code?: string; error?: string; data?: { reason?: string } },
): string | undefined {
  return payload.code ?? payload.data?.reason ??
    (payload.error?.startsWith("NSFW access denied: ",) ? payload.error.slice(20,) : undefined);
}

/** Envelope fields a failure body can carry (also read by `failureReason`). */
type FailureEnvelope = Parameters<typeof failureReason>[0];
/** Surface a stable reason from a captured failure body. Typed VN 409s win. */
function sendFailureMessage(error: Error, status?: number,): string {
  const failure = error as Error & { body?: unknown };
  const body = failure.body;
  let envelope: FailureEnvelope | undefined;
  if (typeof body === "string") {
    envelope = jsonParseOr<FailureEnvelope>(body, {},);
  } else if (body && typeof body === "object") {
    envelope = body as FailureEnvelope;
  }

  const typed = envelope?.data?.reason;
  if (status === 409 && (typed === "pending_choice" || typed === "pending_question")) {
    return typed === "pending_choice" ? "VN choice pending" : "VN question pending";
  }

  const reason = envelope ? failureReason(envelope,) : undefined;
  if (!reason && typeof body === "string" && body.startsWith("NSFW access denied: ",)) {
    return error.message + ": " + body.slice(20,);
  }

  return reason ? error.message + ": " + reason : error.message;
}

/**
 * Ask the server to cancel the active generation for `chatId`.
 * Best effort: aborting the local POST/stream is the primary escape.
 * @param chatId - chat whose in-flight generation should stop
 * @param sessionToken - bearer token; omit to run anonymous
 */
export async function cancelGeneration(chatId: string, sessionToken?: string,): Promise<void> {
  await _fetch<unknown>(`${resolveApiBase(API_BASE,)}/api/v1/generation/cancel`, {
    method: "POST",
    auth: sessionToken ? { sessionToken, } : undefined,
    body: { chatId, },
    handle401: false,
  },).catch(() => undefined);
}

/**
 * Send message via POST /api/chats/:id/messages.
 * Shows typing indicator, adds user message + assistant auto-reply.
 * @param host
 * @param text
 * @param attachments - optional asset ids the sent message carries
 * @returns {Promise<void>}
 */
export async function handleSend(
  host: ChatHost,
  text: string,
  attachments?: MessageAttachment[],
): Promise<void> {
  if (!host.chatId) {
    host.showError("No active chat. Press F1 to pick one, or create a chat first.",);
    return;
  }

  if (host.isSending) { return; }

  // F1 can switch chats mid-generation; pin every write below to this chat.
  const chatId = host.chatId;

  host.isSending = true;
  host.showTyping();

  // The POST blocks until generation finishes, so subscribe first: the server
  // replays its buffer plus live tokens over this same channel.
  const stream = openSendStream(host,);
  const postAbort = new AbortController();
  let cancelled = false;
  host.setActiveSend?.({
    chatId,
    abort: (): void => {
      cancelled = true;
      stream.close();
      postAbort.abort();
    },
  },);

  try {
    const payload = attachments?.length
      ? { content: text, role: "user", attachments, }
      : { content: text, role: "user", };

    const bodyResult = safeJsonStringify(payload,);
    const result = await _fetch<{
      id: string;
      assistantMessage?: { id: string; content: string };
    }>(`${resolveApiBase(API_BASE,)}/api/v1/chats/${encodeURIComponent(chatId,)}/messages`, {
      method: "POST",
      auth: host.sessionToken ? { sessionToken: host.sessionToken, } : undefined,
      body: bodyResult.ok ? bodyResult.value : "{}",
      handle401: false,
      // Consent/age 403s carry a stable reason in the body; safeFetch only
      // attaches it to the error when the caller opts in.
      includeErrorBody: true,
      // This POST blocks on a whole assistant generation server-side, so the
      // shared 30s safeFetch default would abort turns the server completes.
      timeout: host.sendTimeoutMs,
      signal: postAbort.signal,
    },);

    stream.close();
    // The POST blocks on a full generation; a switch during that await must
    // not append this turn's rows to the newly selected chat or reload it.
    if (host.chatId !== chatId) { return; }
    host.hideTyping();
    host.setStreamContent?.(null,);
    if (cancelled) { return; }

    if (!result.ok) {
      host.showError(sendFailureMessage(result.error, result.status,),);
      return;
    }

    const data = result.data;

    // Add user message
    host.addMessage({ id: data.id, role: "user", content: text, },);

    // Add assistant auto-reply if present. Live tokens already arrived over
    // SSE; without one, the transcript reload below is the polling fallback.
    if (data.assistantMessage) {
      host.addMessage({
        id: data.assistantMessage.id,
        role: "assistant",
        content: data.assistantMessage.content,
      },);
    } else {
      await loadMessages(host,);
    }
  } catch (error) {
    stream.close();
    host.setStreamContent?.(null,);
    host.hideTyping();
    if (cancelled) { return; }
    if (host.chatId === chatId) {
      host.showError(`Network error: ${(error as Error).message}`,);
    }
  } finally {
    host.setActiveSend?.(null,);
    host.isSending = false;
    host.requestRender();
  }
}

/** Rows per page. The widget renders one page — the newest one. */
const PAGE_SIZE = 200;

/** One page of GET /api/v1/chats/:id/messages, as `jsonPaginated` shapes it. */
interface MessagesPage {
  data: ChatMessage[];
  pagination?: {
    total?: number;
    page?: number;
    pageSize?: number;
    totalPages?: number;
  };
}

/** Result of one page fetch; the failure arm carries the line to render. */
type PageFetch = { ok: true; page: MessagesPage } | { ok: false; message: string };

/** Fetch one page of a chat's messages.
 * @param options - the host (for its token), the percent-encoded chat id, the page
 * @returns the page envelope, or the error message to show in the list
 */
async function fetchMessagesPage(
  options: { host: ChatHost; chatId: string; page: number },
): Promise<PageFetch> {
  const { host, chatId, page, } = options;
  const url = `${resolveApiBase(API_BASE,)}/api/v1/chats/${chatId}/messages?page=${page}&pageSize=${PAGE_SIZE}`;
  const result = await _fetch<MessagesPage>(url, {
    auth: host.sessionToken ? { sessionToken: host.sessionToken, } : undefined,
    handle401: false,
  },);

  if (!result.ok) {
    return {
      ok: false,
      message: result.status !== undefined
        ? `Failed to load messages (HTTP ${result.status})`
        : `Network error loading messages: ${result.error.message}`,
    };
  }

  return { ok: true, page: result.data, };
}

/**
 * Load the chat's newest messages into the list.
 *
 * The endpoint pages by `page`/`pageSize` and answers `jsonPaginated`, which
 * nests its metadata under `pagination` (src/routes/http-utils/responses.ts);
 * there is no cursor. Rows come back oldest-first, so page 1 is the START of the
 * chat — reading only that page would show the opening turns forever. The first
 * read therefore learns `totalPages`, and a chat longer than one page is re-read
 * at its last page. Two requests, and only for the long ones.
 *
 * Both requests are chat-scoped: the widget can switch chats (clearing the
 * list) while a page is in flight, and that chat's own `loadMessages` races
 * this one. Every continuation therefore re-checks the requested id against
 * `host.chatId` and drops the rows when the chat moved on — otherwise the
 * previous chat's transcript lands in the new one's list.
 * @param host
 * @returns {Promise<void>}
 */
export async function loadMessages(host: ChatHost,): Promise<void> {
  const requestedChatId = host.chatId;
  if (!requestedChatId) { return; }
  const chatId = encodeURIComponent(requestedChatId,);
  const stillCurrent = (): boolean => host.chatId === requestedChatId;
  try {
    const first = await fetchMessagesPage({ host, chatId, page: 1, },);
    if (!stillCurrent()) { return; }
    if (!first.ok) {
      host.showError(first.message,);
      return;
    }

    const totalPages = first.page.pagination?.totalPages ?? 1;
    if (totalPages <= 1) {
      host.setMessages(first.page.data ?? [],);
      return;
    }

    const last = await fetchMessagesPage({ host, chatId, page: totalPages, },);
    if (!stillCurrent()) { return; }
    if (!last.ok) {
      host.showError(last.message,);
      return;
    }

    host.setMessages(last.page.data ?? [],);
  } catch (error) {
    // `safeFetch` reports network failures as result objects, not throws, so a
    // stale fetch is already dropped by the checks above; this arm only guards
    // an unexpected throw from a host callback.
    host.showError(`Network error loading messages: ${(error as Error).message}`,);
  }
}

/**
 * Fetch the live slash-command registry.
 *
 * Served by `commandsRoutes` (src/routes/commands/index.ts), mounted under
 * /api/v1 by the admin-surface barrel. Auth-gated like every assistant route;
 * `chatId` is passed only so the route can echo the caller's role hint.
 * @param sessionToken - bearer token; omit to run anonymous
 * @param chatId - active chat, for the route's display-only role hint
 * @returns the registry, or an error message to surface in place of the strip
 */
export async function loadCommands(
  sessionToken: string | undefined,
  chatId: string | null,
): Promise<CommandListResult> {
  try {
    const query = chatId ? `?chatId=${encodeURIComponent(chatId,)}` : "";
    const result = await _fetch<CommandsEnvelope>(`${resolveApiBase(API_BASE,)}/api/v1/commands${query}`, {
      auth: sessionToken ? { sessionToken, } : undefined,
      handle401: false,
    },);

    if (!result.ok) { return { ok: false, error: `HTTP ${result.status}`, }; }

    return { ok: true, data: result.data.data ?? [], };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }
}

/**
 * One generated image, as `handleImageGeneration` shapes it
 * (`src/generation/image-gen-route.ts` answers `{ data: assets }`).
 */
export interface GeneratedAsset {
  id: string;
  url: string;
  filename: string;
  mimeType: string;
}

/** Result of an image-generation call. */
export type ImageGenResult =
  | { ok: true; assets: GeneratedAsset[] }
  | { ok: false; error: string };

/** Result of an asset-upload call. */
export type UploadResult =
  | { ok: true; assetId: string }
  | { ok: false; error: string };

/**
 * Generate an image via POST /api/v1/generation/image.
 *
 * The `chatId` is sent so the server links the output to the active chat —
 * the chat-scoped sidebar picks it up on the next `loadAssets`, no separate
 * attach step needed for freshly generated images. Timeout is the host's
 * send timeout: image backends run for minutes, not seconds.
 * @param host - the chat widget (for its chat id and token)
 * @param prompt - the image prompt
 * @returns the generated assets, or the error line to render
 */
export async function generateImage(host: ChatHost, prompt: string,): Promise<ImageGenResult> {
  if (!host.chatId) {
    return { ok: false, error: "No active chat. Press F1 to pick one, or create a chat first.", };
  }

  const trimmed = prompt.trim();
  if (!trimmed) {
    return { ok: false, error: "Usage: /image <prompt> — describe the image to generate.", };
  }

  try {
    const result = await _fetch<{ data: GeneratedAsset[] }>(
      `${resolveApiBase(API_BASE,)}/api/v1/generation/image`,
      {
        method: "POST",
        auth: host.sessionToken ? { sessionToken: host.sessionToken, } : undefined,
        body: { prompt: trimmed, chatId: host.chatId, },
        handle401: false,
        timeout: host.sendTimeoutMs,
      },
    );

    if (!result.ok) {
      return {
        ok: false,
        error: result.status !== undefined
          ? `Image generation failed (HTTP ${result.status})`
          : `Network error generating image: ${result.error.message}`,
      };
    }

    return { ok: true, assets: result.data.data ?? [], };
  } catch (error) {
    return { ok: false, error: `Network error generating image: ${(error as Error).message}`, };
  }
}

/** Read a local path into an uploadable `File`, or the error line to render. */
async function readUploadFile(filePath: string,): Promise<{ ok: true; file: File } | { ok: false; error: string }> {
  try {
    const buf = await Bun.file(filePath,).arrayBuffer();
    const slash = filePath.lastIndexOf("/",);
    return {
      ok: true,
      file: new File([buf,], slash >= 0 ? filePath.slice(slash + 1,) : filePath,),
    };
  } catch (error) {
    return { ok: false, error: `Cannot read ${filePath}: ${(error as Error).message}`, };
  }
}

/**
 * Upload a local file via multipart POST /api/v1/assets.
 *
 * `safeFetch` passes `FormData` through untouched (no JSON content-type),
 * so this is the same upload the web gallery performs. The returned id feeds
 * the sidebar attach flow or a message send's attachments.
 * @param host - the chat widget (for its token)
 * @param filePath - local path to upload
 * @returns the new asset id, or the error line to render
 */
export async function uploadAsset(host: ChatHost, filePath: string,): Promise<UploadResult> {
  const trimmed = filePath.trim();
  if (!trimmed) {
    return { ok: false, error: "Usage: /upload <path> — upload a local file as an asset.", };
  }

  let file: File;
  const read = await readUploadFile(trimmed,);
  if (!read.ok) { return read; }
  file = read.file;

  try {
    const form = new FormData();
    form.append("file", file,);
    const result = await _fetch<{ id: string }>(`${resolveApiBase(API_BASE,)}/api/v1/assets`, {
      method: "POST",
      auth: host.sessionToken ? { sessionToken: host.sessionToken, } : undefined,
      body: form,
      handle401: false,
      timeout: host.sendTimeoutMs,
    },);

    if (!result.ok) {
      return {
        ok: false,
        error: result.status !== undefined
          ? `Upload failed (HTTP ${result.status})`
          : `Network error uploading: ${result.error.message}`,
      };
    }

    if (!result.data.id) {
      return { ok: false, error: "Upload succeeded but returned no asset id", };
    }

    return { ok: true, assetId: result.data.id, };
  } catch (error) {
    return { ok: false, error: `Network error uploading: ${(error as Error).message}`, };
  }
}
