// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Generation control-plane reads for the TUI chat (active count, quota
 * gauges, per-chat generation status, video job status), split out of
 * `chat/api.ts`. All four routes answer through `getGeneration`.
 */
import { resolveApiBase, } from "../../utils/api-base";
import { API_BASE, fetchJson, } from "./api-transport";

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
  const result = await fetchJson<{ data?: T } & T>(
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
