// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 528
// One API client surface for the TUI chat widgets: request shaping, envelope
// parsing and the stale-chat guards all read the same page/pagination contract.
import type { CommandValveSpec, } from "../../assistant/commands/valves";
import { buildImageGenOptionsBody, type ImageGenOptions, } from "../../frontend/alpine/image-gen-options";
import { asError, safeFetch as _realFetch, } from "../../utils";
import { getApiBase, resolveApiBase, } from "../../utils/api-base";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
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

/**
 * The JSON fetch seam, for modules split out of this file so a test's
 * `setFetch` still reaches them.
 * @param url - absolute request URL
 * @param options - safeFetch request options
 * @returns the parsed envelope or its failure arm
 */
export function fetchJson<T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> {
  return _fetch<T>(url, options,);
}

/** Attachment descriptor for a message send, mirroring `MessageCreateBody`. */
export interface MessageAttachment {
  assetId: string;
  /** Optional display label (e.g. `voice-note`); the server echoes it on the attachment. */
  label?: string;
  /** Optional send order within the message's attachments. */
  order?: number;
}

/** Pull the stable reason out of an error envelope (any carrier). */
export function failureReason(
  payload: { code?: string; error?: string; data?: { reason?: string } },
): string | undefined {
  return payload.code ?? payload.data?.reason ??
    (payload.error?.startsWith("NSFW access denied: ",) ? payload.error.slice(20,) : undefined);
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

    const totalPages = Math.max(1, first.page.pagination?.totalPages ?? 1,);
    if (totalPages <= 1) {
      host.paging = { page: 1, totalPages: 1, };
      host.setMessages(first.page.data ?? [],);
      return;
    }

    const last = await fetchMessagesPage({ host, chatId, page: totalPages, },);
    if (!stillCurrent()) { return; }
    if (!last.ok) {
      host.showError(last.message,);
      return;
    }

    host.paging = { page: totalPages, totalPages, };
    host.setMessages(last.page.data ?? [],);
  } catch (error) {
    // `safeFetch` reports network failures as result objects, not throws, so a
    // stale fetch is already dropped by the checks above; this arm only guards
    // an unexpected throw from a host callback.
    host.showError(`Network error loading messages: ${asError(error,).message}`,);
  }
}

/**
 * Load one older page above the transcript window.
 *
 * `loadMessages` leaves a paging cursor on the host; this reads the page
 * before it and prepends its rows, so a long chat can be walked backwards
 * without dropping the tail. The cursor moves before the request: a second
 * scroll-up while this page is in flight must not fetch and prepend it twice.
 * The widget deduplicates by message id, which also covers a retried page.
 * @param host - the chat widget (for its chat id, token and paging cursor)
 */
export async function loadEarlierMessages(host: ChatHost,): Promise<void> {
  const requestedChatId = host.chatId;
  const paging = host.paging;
  if (!requestedChatId || !paging || paging.page <= 1) { return; }
  const chatId = encodeURIComponent(requestedChatId,);
  const page = paging.page - 1;
  paging.page = page;
  try {
    const fetched = await fetchMessagesPage({ host, chatId, page, },);
    if (host.chatId !== requestedChatId) { return; }
    if (!fetched.ok) {
      paging.page = page + 1;
      host.showError(fetched.message,);
      return;
    }

    host.prependMessages?.(fetched.page.data ?? [],);
  } catch (error) {
    paging.page = page + 1;
    host.showError(`Network error loading messages: ${asError(error,).message}`,);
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

/** Result of an asset-delete call. */
export type DeleteResult = { ok: true } | { ok: false; error: string };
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
export async function generateImage(
  host: ChatHost,
  prompt: string,
  options: ImageGenCommandOptions = {},
): Promise<ImageGenResult> {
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
        body: {
          prompt: trimmed,
          chatId: host.chatId,
          ...buildImageGenOptionsBody(options,),
          ...(options.init_image ? { init_image: options.init_image, } : {}),
        },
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
    return { ok: false, error: `Network error generating image: ${asError(error,).message}`, };
  }
}

// ── /image flags and generation status surfaces ──────────────────────────

/** Result of parsing `/image <prompt> [--flag value ...]`. */
export interface ImageGenFlags {
  prompt: string;
  options: ImageGenCommandOptions;
  /** Unknown flags or non-numeric numeric values; never silently dropped. */
  invalidFlags: string[];
}

/** Option shape the TUI `/image` command can express, incl. img2img init. */
export type ImageGenCommandOptions = Partial<ImageGenOptions> & {
  /** Owning asset id of the img2img init image (`req.init_image`). */
  init_image?: string;
};
/** CLI flag → `ImageGenCommandOptions` field; names match `POST /api/v1/generation/image`. */
const IMAGE_FLAG_KEYS: Readonly<Record<string, keyof ImageGenCommandOptions>> = {
  "--size": "size",
  "--init-image": "init_image",
  "--width": "width",
  "--height": "height",
  "--steps": "steps",
  "--cfg": "cfgScale",
  "--cfgscale": "cfgScale",
  "--seed": "seed",
  "--sampler": "sampler_name",
  "--sampler-name": "sampler_name",
  "--scheduler": "scheduler",
  "--negative": "negative_prompt",
  "--n": "n",
  "--format": "output_format",
};

/** Option keys whose CLI values must parse as finite numbers. */
const NUMERIC_OPTIONS = new Set<string>([
  "width",
  "height",
  "steps",
  "cfgScale",
  "seed",
  "n",
],);

/**
 * Parse `/image` flags into the same option shape the Web sheet builds.
 * Supports `--key value`, `--key=value`, and quoted values; option assembly
 * is delegated to `buildImageGenOptionsBody` so the Web and TUI agree.
 * @param input - text after `/image `
 */
export function parseImageGenFlags(input: string,): ImageGenFlags {
  const tokens = input.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g,) ?? [];
  const prompt: string[] = [];
  const options: Partial<ImageGenOptions> = {};
  const invalidFlags: string[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const raw = tokens[i]!;
    if (!raw.startsWith("--",)) {
      prompt.push(unquote(raw,),);
      continue;
    }

    const eq = raw.indexOf("=",);
    const key = (eq === -1 ? raw : raw.slice(0, eq,)).toLowerCase();
    const optionKey = IMAGE_FLAG_KEYS[key];
    if (optionKey === undefined) {
      invalidFlags.push(raw,);
      if (eq === -1 && tokens[i + 1] !== undefined && !tokens[i + 1]!.startsWith("--",)) { i++; }
      continue;
    }

    let value = eq === -1 ? tokens[i + 1] : raw.slice(eq + 1,);
    if (eq === -1 && value !== undefined && !value.startsWith("--",)) { i++; }
    if (value === undefined) {
      invalidFlags.push(raw,);
      continue;
    }

    value = unquote(value,);
    if (NUMERIC_OPTIONS.has(optionKey,)) {
      const num = Number(value,);
      if (value === "" || !Number.isFinite(num,)) {
        invalidFlags.push(raw,);
        continue;
      }

      (options as Record<string, number | string>)[optionKey] = num;
      continue;
    }

    (options as Record<string, number | string>)[optionKey] = value;
  }

  return { prompt: prompt.join(" ",).trim(), options, invalidFlags, };
}

/** Strip one pair of surrounding quotes from a token. */
function unquote(token: string,): string {
  return token.length >= 2 && (token.startsWith('"',) || token.startsWith("'",))
    ? token.slice(1, -1,)
    : token;
}

/** Narrowed response of GET /api/v1/generation/active/me. */
export interface ActiveGenerationCount {
  count: number;
}

/** One resource's quota gauge from GET /api/v1/generation/quota-state. */
export interface QuotaResourceState {
  id: string;
  provider: string;
  status: string;
  overQuota: boolean;
  dimensions: Array<{ key: string; used: number; ceiling: number | null }>;
}

/** Narrowed response of GET /api/v1/generation/quota-state. */
export interface QuotaState {
  resources: QuotaResourceState[];
  isAdmin: boolean;
}

/** Narrowed response of GET /api/v1/generation/status/:chatId. */
export interface GenerationStatus {
  isActive: boolean;
  attemptId: string | null;
  lastSeq: number | null;
  generation: {
    attemptId: string;
    chatId: string;
    actorId: string;
    status: string;
    elapsedMs: number;
    chunksReceived: number;
    charsReceived: number;
  } | null;
}

/** Narrowed `data` of GET /api/v1/generation/video/status/:jobId. */
export interface VideoJobStatus {
  jobId: string;
  status: string;
  deferred?: boolean;
  error?: string;
}

/** One authenticated GET against the generation control-plane routes. */
async function getGeneration<T,>(
  path: string,
  sessionToken: string | undefined,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  const result = await _fetch<{ data?: T } & T>(
    `${resolveApiBase(API_BASE,)}${path}`,
    { auth: sessionToken ? { sessionToken, } : undefined, handle401: false, },
  );

  if (!result.ok) {
    return { ok: false, error: result.status !== undefined ? `HTTP ${result.status}` : result.error.message, };
  }

  const payload = result.data;
  return {
    ok: true,
    data: payload !== null && typeof payload === "object" && "data" in payload && payload.data !== undefined
      ? payload.data
      : payload,
  };
}

/** @returns the caller's active generation count. */
export function getOwnActiveCount(
  sessionToken: string | undefined,
): Promise<{ ok: true; data: ActiveGenerationCount } | { ok: false; error: string }> {
  return getGeneration("/api/v1/generation/active/me", sessionToken,);
}

/** @returns the caller's quota gauges. */
export function getQuotaState(
  sessionToken: string | undefined,
): Promise<{ ok: true; data: QuotaState } | { ok: false; error: string }> {
  return getGeneration("/api/v1/generation/quota-state", sessionToken,);
}

/** @returns live generation status for one chat. */
export function getGenerationStatus(
  chatId: string,
  sessionToken: string | undefined,
): Promise<{ ok: true; data: GenerationStatus } | { ok: false; error: string }> {
  return getGeneration(`/api/v1/generation/status/${encodeURIComponent(chatId,)}`, sessionToken,);
}

/** @returns one video job's status; 404 for foreign jobs. */
export function getVideoJobStatus(
  jobId: string,
  sessionToken: string | undefined,
): Promise<{ ok: true; data: VideoJobStatus } | { ok: false; error: string }> {
  return getGeneration(`/api/v1/generation/video/status/${encodeURIComponent(jobId,)}`, sessionToken,);
}

/** Extension -> audio mime fallback when `Bun.file().type` is empty/non-audio. */
const AUDIO_MIME_BY_EXT: Readonly<Record<string, string>> = {
  aac: "audio/aac",
  flac: "audio/flac",
  m4a: "audio/m4a",
  mp3: "audio/mpeg",
  mp4: "audio/mp4",
  oga: "audio/ogg",
  ogg: "audio/ogg",
  opus: "audio/opus",
  wav: "audio/wav",
  webm: "audio/webm",
};

/** Explicit audio mime for a voice-note upload; never empty (backend 422s on empty). */
function voiceNoteMime(filePath: string,): string {
  const bunType = Bun.file(filePath,).type;
  if (bunType.startsWith("audio/",)) {
    return bunType;
  }

  const dot = filePath.lastIndexOf(".",);
  const byExt = dot >= 0 ? AUDIO_MIME_BY_EXT[filePath.slice(dot + 1,).toLowerCase()] : undefined;
  return byExt ?? (bunType || "application/octet-stream");
}

/** Read a local path into an uploadable `File`, or the error line to render. */
async function readUploadFile(
  filePath: string,
  mime?: string,
): Promise<{ ok: true; file: File } | { ok: false; error: string }> {
  try {
    const buf = await Bun.file(filePath,).arrayBuffer();
    const slash = filePath.lastIndexOf("/",);
    return {
      ok: true,
      file: new File(
        [buf,],
        slash >= 0 ? filePath.slice(slash + 1,) : filePath,
        mime ? { type: mime, } : undefined,
      ),
    };
  } catch (error) {
    return { ok: false, error: `Cannot read ${filePath}: ${asError(error,).message}`, };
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
    return { ok: false, error: `Network error uploading: ${asError(error,).message}`, };
  }
}

/**
 * Upload a local audio file as a chat voice note via multipart
 * POST /api/v1/chats/:id/voice-notes (audio-mime allowlist; an explicit
 * mime is required — the backend 422s an empty/unknown type, which is why
 * `readUploadFile` receives `voiceNoteMime(trimmed)` here).
 *
 * ponytail: transcription deferred — no WAV transcode (web `blobToWav`) or
 * ffmpeg step in the TUI; the file uploads as-is and the caller sends it as
 * a mic attachment. Add a transcode only if non-WAV sources must transcribe.
 * @param host - the chat widget (for its chat id + token)
 * @param filePath - local path to upload (path argument only; no picker or
 *   `~` expansion, parity with `/upload`)
 * @returns the new asset id, or the error line to render
 */
export async function uploadVoiceNote(host: ChatHost, filePath: string,): Promise<UploadResult> {
  const trimmed = filePath.trim();
  if (!trimmed) {
    return { ok: false, error: "Usage: /voice-note <path> — upload a local audio file as a voice note.", };
  }

  if (!host.chatId) {
    return { ok: false, error: "No active chat. Create or select a chat first.", };
  }

  const read = await readUploadFile(trimmed, voiceNoteMime(trimmed,),);
  if (!read.ok) {
    return read;
  }

  try {
    const form = new FormData();
    form.append("file", read.file,);
    const result = await _fetch<{ id: string }>(
      `${resolveApiBase(API_BASE,)}/api/v1/chats/${encodeURIComponent(host.chatId,)}/voice-notes`,
      {
        method: "POST",
        auth: host.sessionToken ? { sessionToken: host.sessionToken, } : undefined,
        body: form,
        handle401: false,
        timeout: host.sendTimeoutMs,
      },
    );

    if (!result.ok) {
      return {
        ok: false,
        error: result.status !== undefined
          ? `Voice-note upload failed (HTTP ${result.status})`
          : `Network error uploading voice note: ${result.error.message}`,
      };
    }

    if (!result.data.id) {
      return { ok: false, error: "Voice-note upload succeeded but returned no asset id", };
    }

    return { ok: true, assetId: result.data.id, };
  } catch (error) {
    return { ok: false, error: `Network error uploading voice note: ${asError(error,).message}`, };
  }
}

/**
 * Delete one asset via DELETE /api/v1/assets/:id (owner-only; 204, no body).
 * @param host - the chat widget (for its token)
 * @param assetId - id of the asset to delete
 * @returns `{ ok: true }` on 204, or the error line to render
 */
export async function deleteAsset(host: ChatHost, assetId: string,): Promise<DeleteResult> {
  try {
    const result = await _fetch<unknown>(
      `${resolveApiBase(API_BASE,)}/api/v1/assets/${encodeURIComponent(assetId,)}`,
      {
        method: "DELETE",
        auth: host.sessionToken ? { sessionToken: host.sessionToken, } : undefined,
        handle401: false,
        parseJson: false,
        timeout: host.sendTimeoutMs,
      },
    );

    if (!result.ok) {
      return {
        ok: false,
        error: result.status !== undefined
          ? `Delete failed (HTTP ${result.status})`
          : `Network error deleting: ${result.error.message}`,
      };
    }

    return { ok: true, };
  } catch (error) {
    return { ok: false, error: `Network error deleting: ${asError(error,).message}`, };
  }
}

/** Minimal asset row returned by GET /api/v1/assets. */
export interface ChatAsset {
  id: string;
  filename: string;
  mime_type?: string;
  asset_type?: string;
  storage_path?: string;
}

export type ChatAssetsResult =
  | { ok: true; assets: ChatAsset[] }
  | { ok: false; error: string };

/**
 * List assets linked to a chat via GET /api/v1/assets?entity_type=chat&entity_id=...
 * @param chatId - chat whose linked assets to list
 * @param sessionToken - bearer token; omit to run anonymous
 */
export async function listChatAssets(
  chatId: string,
  sessionToken: string | undefined,
): Promise<ChatAssetsResult> {
  const query = new URLSearchParams({
    entity_type: "chat",
    entity_id: chatId,
    pageSize: "200",
  },);

  const result = await _fetch<{ data?: ChatAsset[] }>(
    `${resolveApiBase(API_BASE,)}/api/v1/assets?${query.toString()}`,
    {
      method: "GET",
      auth: sessionToken ? { sessionToken, } : undefined,
      handle401: false,
    },
  );

  if (!result.ok) {
    return {
      ok: false,
      error: result.status !== undefined
        ? `Failed to load assets (HTTP ${result.status})`
        : `Network error loading assets: ${result.error.message}`,
    };
  }

  return { ok: true, assets: Array.isArray(result.data.data,) ? result.data.data : [], };
}
