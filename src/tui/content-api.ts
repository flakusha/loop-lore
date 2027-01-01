// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 447
// Cohesive TUI content/asset HTTP client surface; all endpoints share one Result/setFetch/sanitize contract.
/**
 * TUI content/asset HTTP layer — tags, face-anchor, matte, reviews, GIF,
 * RAG, templates, personas, analytics, proactive, builder chains, blog.
 * Clones the admin-status/account seams (Result + setFetch + sanitizeReason).
 *
 * DELETE-with-body: `safeFetch` JSON-serializes `body` for any method
 * (serializeBody has no DELETE carve-out), so tag-remove / proposition-dismiss
 * send real DELETE bodies — no unsupported-result shim needed.
 *
 * Envelope: most routes answer bare JSON, some wrap in `{ data }`; `call`
 * unwraps a `data` key when present so callers see one shape.
 */

import { safeFetch as _realFetch, } from "../utils";
import type { FetchFailure, } from "../utils/safe-fetch/types";

import { API_BASE, } from "./chat/api";

/** Result shape shared by every content call. */
export type ContentResult<T,> =
  | { ok: true; data: T }
  | { ok: false; error: string; status?: number };

/** A loosely-typed server row; renderers pick the fields they show. */
export type ContentRow = Record<string, unknown>;

/** One asset tag row (GET/POST /assets/:id/tags). */
export interface AssetTagView {
  tag: string;
  scope: string;
}

/** One suggested tag (GET /assets/:id/tag-propositions). */
export interface TagPropositionView {
  tag: string;
  provenance?: string;
}

/** Face-anchor suggestion (200 /assets/:id/face-anchor). */
export interface FaceAnchorView {
  x: number;
  y: number;
  source: string;
}

/** Matte job status (GET /assets/:id/matte). */
export interface MatteStatusView {
  status: string;
  error?: string;
}

/** Builder validate reply (POST /comfyui-builder/validate). */
export interface BuilderValidateView {
  ok: boolean;
  issues: Array<{ kind: string; message: string }>;
}

let _fetch = _realFetch;

/** @param fn - replacement for the real `safeFetch` (test seam) */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/** Server reasons are untrusted text: strip markup, bound length (account-api clone). */
function sanitizeReason(text: string,): string | undefined {
  const value = text.replace(/<[^>]*>/g, "",).replace(/\s+/g, " ",).trim();
  if (!value) { return undefined; }
  return value.length > 200 ? `${value.slice(0, 200,)}…` : value;
}

/** @param error - failed fetch, whose body is present only when opted in */
function serverReason(error: Error,): string | undefined {
  const body = (error as FetchFailure).body;
  if (typeof body === "string") { return body; }
  if (body !== null && typeof body === "object" && "error" in body && typeof body.error === "string") {
    return body.error;
  }

  if (body !== null && typeof body === "object" && "message" in body && typeof body.message === "string") {
    return body.message;
  }

  return undefined;
}

/** @param status - HTTP status, when the server answered */
function failure<T,>(status: number | undefined, reason?: string,): ContentResult<T> {
  if (status === 401) { return { ok: false, error: "Session expired — sign in again", status, }; }
  const message = sanitizeReason(reason ?? "",) ?? (status !== undefined ? `HTTP ${status}` : "request failed");
  return { ok: false, error: message, status, };
}

interface CallOptions {
  method?: string;
  body?: unknown;
}

/** One authenticated call under /api/v1; unwraps a `{ data }` envelope when present. */
async function call<T,>(
  path: string,
  sessionToken: string | undefined,
  options: CallOptions = {},
): Promise<ContentResult<T>> {
  try {
    const result = await _fetch<unknown>(`${API_BASE}/api/v1${path}`, {
      method: options.method ?? "GET",
      auth: sessionToken ? { sessionToken, } : undefined,
      body: options.body,
      includeErrorBody: true,
      handle401: false,
    },);

    if (!result.ok) { return failure(result.status, serverReason(result.error,),); }
    const payload: unknown = result.data;
    let data: unknown = payload;
    if (payload !== null && typeof payload === "object" && "data" in payload) {
      data = payload.data;
    }

    return { ok: true, data: data as T, };
  } catch {
    return { ok: false, error: "request failed", };
  }
}

/** @param data - payload after envelope unwrap */
function rows(data: unknown, key: string,): ContentRow[] {
  if (Array.isArray(data,)) { return data as ContentRow[]; }
  if (data !== null && typeof data === "object" && key in data) {
    const value: unknown = Reflect.get(data, key,);
    if (Array.isArray(value,)) { return value as ContentRow[]; }
  }

  return [];
}

/** List call whose payload nests rows under `key` (or is a bare array). */
async function listRows(
  path: string,
  sessionToken: string | undefined,
  key: string,
): Promise<ContentResult<ContentRow[]>> {
  const result = await call<unknown>(path, sessionToken,);
  return result.ok ? { ok: true, data: rows(result.data, key,), } : result;
}

/** @param value - raw query value */
function qs(value: string | undefined, name: string,): string {
  return value ? `&${name}=${encodeURIComponent(value,)}` : "";
}

// ── Asset tags ──────────────────────────────────────────────────────────────

/** @param options - asset id + bearer token */
export function listAssetTags(
  options: { assetId: string; sessionToken?: string },
): Promise<ContentResult<AssetTagView[]>> {
  return listRows(`/assets/${encodeURIComponent(options.assetId,)}/tags`, options.sessionToken, "tags",) as Promise<
    ContentResult<AssetTagView[]>
  >;
}

/** @param options - asset id + bearer token */
export function listTagPropositions(
  options: { assetId: string; sessionToken?: string },
): Promise<ContentResult<TagPropositionView[]>> {
  return listRows(
    `/assets/${encodeURIComponent(options.assetId,)}/tag-propositions`,
    options.sessionToken,
    "propositions",
  ) as Promise<ContentResult<TagPropositionView[]>>;
}

/** @param options - optional prefix + bearer token */
export function tagAutocomplete(
  options: { q?: string; sessionToken?: string } = {},
): Promise<ContentResult<ContentRow[]>> {
  return listRows(`/tag-autocomplete?${qs(options.q, "q",).slice(1,)}`, options.sessionToken, "tags",);
}

/** @param options - asset id, tag, scope (`user` default) + token */
export function addAssetTag(
  options: { assetId: string; tag: string; scope?: string; sessionToken?: string },
): Promise<ContentResult<ContentRow>> {
  return call(`/assets/${encodeURIComponent(options.assetId,)}/tags`, options.sessionToken, {
    method: "POST",
    body: { tag: options.tag, scope: options.scope ?? "user", },
  },);
}

/** DELETE-with-body (supported: see header). @param options - asset id, tag, scope + token */
export function removeAssetTag(
  options: { assetId: string; tag: string; scope?: string; sessionToken?: string },
): Promise<ContentResult<true>> {
  return call<true>(`/assets/${encodeURIComponent(options.assetId,)}/tags`, options.sessionToken, {
    method: "DELETE",
    body: { tag: options.tag, scope: options.scope ?? "user", },
  },);
}

/** @param options - asset id, old/new tags, scope + token */
export function renameAssetTag(
  options: { assetId: string; oldTag: string; newTag: string; scope?: string; sessionToken?: string },
): Promise<ContentResult<ContentRow>> {
  return call(`/assets/${encodeURIComponent(options.assetId,)}/tags/rename`, options.sessionToken, {
    method: "POST",
    body: { oldTag: options.oldTag, newTag: options.newTag, scope: options.scope ?? "user", },
  },);
}

/** DELETE-with-body (supported: see header). @param options - asset id, proposed tag + token */
export function dismissTagProposition(
  options: { assetId: string; tag: string; sessionToken?: string },
): Promise<ContentResult<true>> {
  return call<true>(`/assets/${encodeURIComponent(options.assetId,)}/tag-propositions`, options.sessionToken, {
    method: "DELETE",
    body: { tag: options.tag, },
  },);
}

// ── Face-anchor + matte ─────────────────────────────────────────────────────

/** 422 (no face) / 503 (unavailable) surface as `ok:false` with `status`; callers render inline. @param options - asset id + token */
export function getFaceAnchor(
  options: { assetId: string; sessionToken?: string },
): Promise<ContentResult<FaceAnchorView>> {
  return call<FaceAnchorView>(`/assets/${encodeURIComponent(options.assetId,)}/face-anchor`, options.sessionToken,);
}

/** @param options - asset id + token */
export function getMatteStatus(
  options: { assetId: string; sessionToken?: string },
): Promise<ContentResult<MatteStatusView>> {
  return call<MatteStatusView>(`/assets/${encodeURIComponent(options.assetId,)}/matte`, options.sessionToken,);
}

/** @param options - asset id + token */
export function enqueueMatte(
  options: { assetId: string; sessionToken?: string },
): Promise<ContentResult<MatteStatusView>> {
  return call<MatteStatusView>(`/assets/${encodeURIComponent(options.assetId,)}/matte`, options.sessionToken, {
    method: "POST",
  },);
}

// ── Asset review ────────────────────────────────────────────────────────────

/** @param options - optional state/limit/offset + token */
export function listReviewQueue(
  options: { state?: string; limit?: number; offset?: number; sessionToken?: string } = {},
): Promise<ContentResult<ContentRow[]>> {
  const state = options.state ? `state=${encodeURIComponent(options.state,)}&` : "";
  const limit = options.limit ? `limit=${options.limit}&` : "";
  const offset = options.offset ? `offset=${options.offset}` : "";
  return listRows(`/admin/asset-reviews?${state}${limit}${offset}`, options.sessionToken, "reviews",);
}

/** @param options - asset id + token */
export function getAssetReview(
  options: { assetId: string; sessionToken?: string },
): Promise<ContentResult<ContentRow>> {
  return call(`/assets/${encodeURIComponent(options.assetId,)}/review`, options.sessionToken,);
}

/** @param options - asset id, optional reason + token */
export function flagAssetReview(
  options: { assetId: string; reason?: string; sessionToken?: string },
): Promise<ContentResult<ContentRow>> {
  return call(`/assets/${encodeURIComponent(options.assetId,)}/review/flag`, options.sessionToken, {
    method: "POST",
    body: { reason: options.reason, },
  },);
}

/** @param options - asset id, optional reason + token */
export function approveAssetReview(
  options: { assetId: string; reason?: string; sessionToken?: string },
): Promise<ContentResult<ContentRow>> {
  return call(`/assets/${encodeURIComponent(options.assetId,)}/review/approve`, options.sessionToken, {
    method: "POST",
    body: { reason: options.reason, },
  },);
}

/** @param options - asset id, optional reason + token */
export function rejectAssetReview(
  options: { assetId: string; reason?: string; sessionToken?: string },
): Promise<ContentResult<ContentRow>> {
  return call(`/assets/${encodeURIComponent(options.assetId,)}/review/reject`, options.sessionToken, {
    method: "POST",
    body: { reason: options.reason, },
  },);
}

// ── GIF search ──────────────────────────────────────────────────────────────

/** 501 (not configured) surfaces as `ok:false` with `status:501`. @param options - query, optional limit + token */
export function searchGifs(
  options: { q: string; limit?: number; sessionToken?: string },
): Promise<ContentResult<ContentRow[]>> {
  const limit = options.limit ? `&limit=${options.limit}` : "";
  return listRows(`/gifs/search?q=${encodeURIComponent(options.q,)}${limit}`, options.sessionToken, "results",);
}

// ── RAG ─────────────────────────────────────────────────────────────────────

/** @param sessionToken - bearer token */
export function getRagConfig(sessionToken?: string,): Promise<ContentResult<ContentRow>> {
  return call("/rag/config", sessionToken,);
}

/** @param options - optional world/chat scope + token */
export function listRagDocuments(
  options: { worldId?: string; chatId?: string; sessionToken?: string } = {},
): Promise<ContentResult<ContentRow[]>> {
  const query = `${qs(options.worldId, "worldId",)}${qs(options.chatId, "chatId",)}`;
  return listRows(`/rag/documents?${query.slice(1,)}`, options.sessionToken, "documents",);
}

/** @param options - document id + token */
export function getRagDocument(options: { id: string; sessionToken?: string },): Promise<ContentResult<ContentRow>> {
  return call(`/rag/documents/${encodeURIComponent(options.id,)}`, options.sessionToken,);
}

/** @param options - document id + token */
export function deleteRagDocument(options: { id: string; sessionToken?: string },): Promise<ContentResult<ContentRow>> {
  return call(`/rag/documents/${encodeURIComponent(options.id,)}`, options.sessionToken, { method: "DELETE", },);
}

/** @param options - document id + token */
export function reindexRagDocument(
  options: { id: string; sessionToken?: string },
): Promise<ContentResult<ContentRow>> {
  return call(`/rag/documents/${encodeURIComponent(options.id,)}/reindex`, options.sessionToken, { method: "POST", },);
}

/** Text-only JSON upload (multipart file upload is out of scope). @param options - scope, text, optional title/sourceId + token */
export function uploadRagText(
  options: {
    worldId?: string;
    chatId?: string;
    text: string;
    title?: string;
    sourceId?: string;
    sessionToken?: string;
  },
): Promise<ContentResult<ContentRow>> {
  return call("/rag/documents", options.sessionToken, {
    method: "POST",
    body: {
      worldId: options.worldId,
      chatId: options.chatId,
      text: options.text,
      title: options.title,
      sourceId: options.sourceId,
    },
  },);
}

// ── Templates + personas ────────────────────────────────────────────────────

/** @param options - optional modality filter + bearer token */
export function listTemplates(
  options: { modality?: string; sessionToken?: string } | string = {},
): Promise<ContentResult<ContentRow[]>> {
  const opts = typeof options === "string" ? { sessionToken: options, } : options;
  const q = opts.modality ? `?modality=${encodeURIComponent(opts.modality,)}` : "";
  return listRows(`/templates${q}`, opts.sessionToken, "templates",);
}

/** POST /templates/:id/apply — render a template against context. @param options - template id, apply body + token */
export function applyTemplate(
  options: { id: string; body: ContentRow; sessionToken?: string },
): Promise<ContentResult<ContentRow>> {
  return call(`/templates/${encodeURIComponent(options.id,)}/apply`, options.sessionToken, {
    method: "POST",
    body: options.body,
  },);
}

/** @param options - template id + token */
export function getTemplate(options: { id: string; sessionToken?: string },): Promise<ContentResult<ContentRow>> {
  return call(`/templates/${encodeURIComponent(options.id,)}`, options.sessionToken,);
}

/** @param options - create body + token */
export function createTemplate(
  options: { body: ContentRow; sessionToken?: string },
): Promise<ContentResult<ContentRow>> {
  return call("/templates", options.sessionToken, { method: "POST", body: options.body, },);
}

/** @param options - template id + patch body + token */
export function patchTemplate(
  options: { id: string; body: ContentRow; sessionToken?: string },
): Promise<ContentResult<ContentRow>> {
  return call(`/templates/${encodeURIComponent(options.id,)}`, options.sessionToken, {
    method: "PATCH",
    body: options.body,
  },);
}

/** @param options - template id + token */
export function deleteTemplate(options: { id: string; sessionToken?: string },): Promise<ContentResult<ContentRow>> {
  return call(`/templates/${encodeURIComponent(options.id,)}`, options.sessionToken, { method: "DELETE", },);
}

/** @param sessionToken - bearer token */
export function listPersonas(sessionToken?: string,): Promise<ContentResult<ContentRow[]>> {
  return listRows("/personas", sessionToken, "personas",);
}

/** @param options - persona id + token */
export function getPersona(options: { id: string; sessionToken?: string },): Promise<ContentResult<ContentRow>> {
  return call(`/personas/${encodeURIComponent(options.id,)}`, options.sessionToken,);
}

/** @param options - create body + token */
export function createPersona(
  options: { body: ContentRow; sessionToken?: string },
): Promise<ContentResult<ContentRow>> {
  return call("/personas", options.sessionToken, { method: "POST", body: options.body, },);
}

/** @param options - persona id + patch body + token */
export function patchPersona(
  options: { id: string; body: ContentRow; sessionToken?: string },
): Promise<ContentResult<ContentRow>> {
  return call(`/personas/${encodeURIComponent(options.id,)}`, options.sessionToken, {
    method: "PATCH",
    body: options.body,
  },);
}

/** @param options - persona id + token */
export function deletePersona(options: { id: string; sessionToken?: string },): Promise<ContentResult<ContentRow>> {
  return call(`/personas/${encodeURIComponent(options.id,)}`, options.sessionToken, { method: "DELETE", },);
}

// ── Analytics ───────────────────────────────────────────────────────────────

/** Defensive `unknown` payload (server is `t.Any`); renderers must not trust shape. @param sessionToken - bearer token */
export function getAnalyticsOverview(sessionToken?: string,): Promise<ContentResult<unknown>> {
  return call<unknown>("/analytics/overview", sessionToken,);
}

// ── Proactive messaging (no /send) ──────────────────────────────────────────

/** @param options - chat id + token */
export function listProactiveConfigs(
  options: { chatId: string; sessionToken?: string },
): Promise<ContentResult<ContentRow[]>> {
  return listRows(
    `/proactive-messaging/configs?chatId=${encodeURIComponent(options.chatId,)}`,
    options.sessionToken,
    "configs",
  );
}

/** @param options - chat + actor ids + token */
export function getProactiveConfig(
  options: { chatId: string; actorId: string; sessionToken?: string },
): Promise<ContentResult<ContentRow>> {
  const q = `chatId=${encodeURIComponent(options.chatId,)}&actorId=${encodeURIComponent(options.actorId,)}`;
  return call(`/proactive-messaging/config?${q}`, options.sessionToken,);
}

/** @param options - chat + actor ids + token */
export function checkProactive(
  options: { chatId: string; actorId: string; sessionToken?: string },
): Promise<ContentResult<ContentRow>> {
  const q = `chatId=${encodeURIComponent(options.chatId,)}&actorId=${encodeURIComponent(options.actorId,)}`;
  return call(`/proactive-messaging/check?${q}`, options.sessionToken,);
}

/** @param options - chat + actor ids, config body + token */
export function putProactiveConfig(
  options: { chatId: string; actorId: string; body: ContentRow; sessionToken?: string },
): Promise<ContentResult<ContentRow>> {
  const q = `chatId=${encodeURIComponent(options.chatId,)}&actorId=${encodeURIComponent(options.actorId,)}`;
  return call(`/proactive-messaging/config?${q}`, options.sessionToken, { method: "PUT", body: options.body, },);
}

/** @param options - chat + actor ids + token */
export function deleteProactiveConfig(
  options: { chatId: string; actorId: string; sessionToken?: string },
): Promise<ContentResult<ContentRow>> {
  const q = `chatId=${encodeURIComponent(options.chatId,)}&actorId=${encodeURIComponent(options.actorId,)}`;
  return call(`/proactive-messaging/config?${q}`, options.sessionToken, { method: "DELETE", },);
}

// ── Builder chains + runs ───────────────────────────────────────────────────

/** @param sessionToken - bearer token */
export function listBuilderChains(sessionToken?: string,): Promise<ContentResult<ContentRow[]>> {
  return listRows("/comfyui-builder/chains", sessionToken, "chains",);
}

/** @param options - chain id + token */
export function getBuilderChain(options: { id: string; sessionToken?: string },): Promise<ContentResult<ContentRow>> {
  return call(`/comfyui-builder/chains/${encodeURIComponent(options.id,)}`, options.sessionToken,);
}

/** @param options - create body + token */
export function createBuilderChain(
  options: { body: ContentRow; sessionToken?: string },
): Promise<ContentResult<ContentRow>> {
  return call("/comfyui-builder/chains", options.sessionToken, { method: "POST", body: options.body, },);
}

/** @param options - chain id + patch body + token */
export function patchBuilderChain(
  options: { id: string; body: ContentRow; sessionToken?: string },
): Promise<ContentResult<ContentRow>> {
  return call(`/comfyui-builder/chains/${encodeURIComponent(options.id,)}`, options.sessionToken, {
    method: "PATCH",
    body: options.body,
  },);
}

/** @param options - chain id + token */
export function deleteBuilderChain(
  options: { id: string; sessionToken?: string },
): Promise<ContentResult<ContentRow>> {
  return call(`/comfyui-builder/chains/${encodeURIComponent(options.id,)}`, options.sessionToken, {
    method: "DELETE",
  },);
}

/** @param sessionToken - bearer token */
export function getBuilderPalette(sessionToken?: string,): Promise<ContentResult<ContentRow[]>> {
  return listRows("/comfyui-builder/palette", sessionToken, "palette",);
}

/** @param options - workflow graph + token */
export function validateBuilderGraph(
  options: { workflow: unknown; sessionToken?: string },
): Promise<ContentResult<BuilderValidateView>> {
  return call<BuilderValidateView>("/comfyui-builder/validate", options.sessionToken, {
    method: "POST",
    body: { workflow: options.workflow, },
  },);
}

/** @param options - run-create body + token */
export function createBuilderRun(
  options: { body: ContentRow; sessionToken?: string },
): Promise<ContentResult<ContentRow>> {
  return call("/comfyui-builder/runs", options.sessionToken, { method: "POST", body: options.body, },);
}

/** @param options - run job id + token */
export function getBuilderRunStatus(
  options: { jobId: string; sessionToken?: string },
): Promise<ContentResult<ContentRow>> {
  return call(`/comfyui-builder/runs/${encodeURIComponent(options.jobId,)}`, options.sessionToken,);
}

const TERMINAL_RUN_STATUSES: Record<string, true> = {
  completed: true,
  failed: true,
  error: true,
  cancelled: true,
  canceled: true,
  done: true,
};

/** @param ms - delay length */
function defaultSleep(ms: number,): Promise<void> {
  const { promise, resolve, } = Promise.withResolvers<void>();
  setTimeout(resolve, ms,);
  return promise;
}

/**
 * Poll a builder run until its status is terminal (or attempts run out).
 * @param options - job id, token, attempt cap, delay, injectable sleep (tests)
 * @returns the last status result seen
 */
export async function pollBuilderRun(options: {
  jobId: string;
  sessionToken?: string;
  attempts?: number;
  delayMs?: number;
  sleep?: (ms: number,) => Promise<void>;
},): Promise<ContentResult<ContentRow>> {
  const attempts = options.attempts ?? 30;
  const delayMs = options.delayMs ?? 1000;
  const sleep = options.sleep ?? defaultSleep;
  let last: ContentResult<ContentRow> = { ok: false, error: "request failed", };
  for (let attempt = 0; attempt < attempts; attempt++) {
    last = await getBuilderRunStatus({ jobId: options.jobId, sessionToken: options.sessionToken, },);
    if (!last.ok) { return last; }
    if (TERMINAL_RUN_STATUSES[String(last.data.status ?? "",).toLowerCase()] === true) { return last; }
    if (attempt + 1 < attempts) { await sleep(delayMs,); }
  }

  return last;
}

// ── Blog ────────────────────────────────────────────────────────────────────

/** @param sessionToken - bearer token */
export function listBlogPosts(sessionToken?: string,): Promise<ContentResult<ContentRow[]>> {
  return listRows("/blog/posts", sessionToken, "posts",);
}

/** @param options - post id + token */
export function getBlogPost(options: { id: string; sessionToken?: string },): Promise<ContentResult<ContentRow>> {
  return call(`/blog/posts/${encodeURIComponent(options.id,)}`, options.sessionToken,);
}

/** @param options - create body + token */
export function createBlogPost(
  options: { body: ContentRow; sessionToken?: string },
): Promise<ContentResult<ContentRow>> {
  return call("/blog/posts", options.sessionToken, { method: "POST", body: options.body, },);
}

/** @param options - post id + patch body + token */
export function patchBlogPost(
  options: { id: string; body: ContentRow; sessionToken?: string },
): Promise<ContentResult<ContentRow>> {
  return call(`/blog/posts/${encodeURIComponent(options.id,)}`, options.sessionToken, {
    method: "PATCH",
    body: options.body,
  },);
}

/** @param options - post id + token */
export function deleteBlogPost(options: { id: string; sessionToken?: string },): Promise<ContentResult<ContentRow>> {
  return call(`/blog/posts/${encodeURIComponent(options.id,)}`, options.sessionToken, { method: "DELETE", },);
}
