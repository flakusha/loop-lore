// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared utilities for external server management (llama.cpp, sd.cpp).
 *
 * Used by both the production ServerExternalManager and the e2e test helper.
 */

import { safeFetch, } from "../utils";

export {
  BINARY_CANDIDATES,
  binaryResolutionHint,
  findBinary,
  type FindBinaryOptions,
} from "./external-server-binary";

// ── Port verification ─────────────────────────────────────

/**
 * Best-effort snapshot: does `port` look free *right now*?
 *
 * Bind-then-release is inherently racy (TOCTOU) — another process may grab
 * the port between this check and the later spawn. Callers use it as a fast
 * pre-spawn skip; a busy port can still surface later as a failed readiness
 * wait at spawn.
 * @param port
 * @returns {boolean}
 */
export function isPortFree(port: number,): boolean {
  try {
    const server = Bun.serve({ port, fetch: () => new Response("ok",), },);
    void (async () => {
      try {
        await server.stop();
      } catch {
        /* probe port check — ignore */
      }
    })();

    return true;
  } catch {
    return false;
  }
}

// ── Health check option types ─────────────────────────────

/** */
export interface WaitForHealthOptions {
  timeoutMs: number;
  intervalMs?: number;
}

/** */
export interface WaitForPortOptions {
  timeoutMs: number;
}

// ── Health checks ─────────────────────────────────────────

/**
 * @param url
 * @param opts
 * @returns {Promise<boolean>}
 */
export async function waitForHealth(url: string, opts: WaitForHealthOptions,): Promise<boolean> {
  const intervalMs = opts.intervalMs ?? 500;
  const deadline = Date.now() + opts.timeoutMs;
  while (Date.now() < deadline) {
    // Readiness = any 2xx response; body may be empty/text, not JSON.
    const result = await safeFetch<string>(url, { timeout: 2_000, parseJson: false, },);
    if (result.ok) { return true; }
    await new Promise((r,) => setTimeout(r, intervalMs,));
  }

  return false;
}

/**
 * @param port
 * @param opts
 * @returns {Promise<boolean>}
 */
export async function waitForPort(port: number, opts: WaitForPortOptions,): Promise<boolean> {
  const deadline = Date.now() + opts.timeoutMs;
  while (Date.now() < deadline) {
    const result = await safeFetch(`http://127.0.0.1:${port}/`, { timeout: 2_000, },);
    // Any HTTP response (any status) means the port is serving.
    if (result.ok || result.status !== undefined) { return true; }
    await new Promise((r,) => setTimeout(r, 500,));
  }

  return false;
}

/**
 * @param path
 * @returns {boolean}
 */
export function isHuggingFaceRef(path: string,): boolean {
  return /^[\w-]+\/[\w.-]+:\w+$/i.test(path,);
}
