// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * SSE serialization + live-stream rendering helpers for the generation
 * streaming path. Extracted from stream-to-client.ts (pure refactor, no
 * behavior change) to keep that module under the 250L size ceiling.
 */

import { safeJsonStringify, } from "../../utils";

/**
 * @param obj
 * @returns {string}
 */
export function sseData(obj: unknown,): string {
  const r = safeJsonStringify(obj,);
  return `data: ${r.ok ? r.value : '{"type":"error","error":"serialize failed"}'}\n\n`;
}

/**
 * Escape HTML special characters for safe injection into rendered output.
 *
 * KEPT local on purpose (Bun.escapeHTML adoption, TASK-adopt-bun-escapehtml):
 * the canonical helper lives in src/routes/views/escape-html.ts, and a
 * generation-layer module importing from routes/ would invert the layering.
 * The 5-character table is the canonical equivalent (same entities).
 * @param str
 * @returns {string}
 */
export function escapeHtml(str: string,): string {
  return str
    .replaceAll("&", "&amp;",)
    .replaceAll("<", "&lt;",)
    .replaceAll(">", "&gt;",)
    .replaceAll('"', "&quot;",)
    .replaceAll("'", "&#39;",);
}

/**
 * Render a collapsible tool-call block for the live stream consumer.
 * @param toolName
 * @param toolArguments
 * @returns {string}
 */
export function renderToolCallBlock(toolName: string, toolArguments: string,): string {
  const name = escapeHtml(toolName,);
  const args = escapeHtml(toolArguments,);
  return (
    `<details class="tool-call-block" data-testid="tool-call-block">` +
    `<summary>🛠 Call tool: <code>${name}</code></summary>` +
    `<pre class="tool-call-args">${args}</pre>` +
    `</details>`
  );
}
