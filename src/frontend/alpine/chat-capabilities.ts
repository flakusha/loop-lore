// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Client cache for the served attachment limits (GET /api/v1/capabilities).
 *
 * Loaded once (prewarmed at chat init in chat/lifecycle.ts) and re-read
 * lazily by the composer and GIF picker. When the endpoint is unavailable
 * every consumer falls back to the pre-capabilities behavior (server-side
 * 413/422 remains the backstop) — a failed capabilities fetch must not
 * create a new failure mode.
 */
import { safeResponseJson, } from "../../utils";
import { apiFetch, } from "./htmx";

/** Effective attachment limits served by GET /api/v1/capabilities. */
export interface ChatCapabilities {
  maxUploadBytes: number;
  maxAttachmentsPerMessage: number;
}

let capsPromise: Promise<ChatCapabilities | null> | null = null;

async function loadCapabilities(): Promise<ChatCapabilities | null> {
  try {
    const res = await apiFetch("/api/v1/capabilities",);
    const body = await safeResponseJson(res,) as Partial<ChatCapabilities> | null;
    if (
      body === null ||
      typeof body.maxUploadBytes !== "number" || !Number.isFinite(body.maxUploadBytes,) || body.maxUploadBytes <= 0 ||
      typeof body.maxAttachmentsPerMessage !== "number" ||
      !Number.isInteger(body.maxAttachmentsPerMessage,) || body.maxAttachmentsPerMessage <= 0
    ) {
      return null;
    }

    return { maxUploadBytes: body.maxUploadBytes, maxAttachmentsPerMessage: body.maxAttachmentsPerMessage, };
  } catch {
    return null;
  }
}

/**
 * Served attachment limits, fetched at most once per page load.
 * Resolves to `null` when the endpoint fails or returns a malformed body.
 * @returns {Promise<ChatCapabilities | null>}
 */
export function getChatCapabilities(): Promise<ChatCapabilities | null> {
  capsPromise ??= loadCapabilities();
  return capsPromise;
}

/** Human-readable megabyte figure for the "file too large" toast (e.g. "10" or "7.5"). */
export function formatMaxUploadMb(bytes: number,): string {
  const mb = bytes / (1024 * 1024);
  const rounded = Math.round(mb * 10,) / 10;
  return Number.isInteger(rounded,) ? String(rounded,) : rounded.toFixed(1,);
}

/** Test seam: drop the cached capabilities promise between scenarios. */
export function __resetChatCapabilitiesForTests(): void {
  capsPromise = null;
}
