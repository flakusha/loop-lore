// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { MessageRole, } from "../../db/enums";
import { isRecord, safeJsonParse, safeJsonStringify, } from "../../utils";
import { sqliteUtcToIso, } from "../../utils/date";
import { renderShortcodes, } from "../shortcode-emoji";
// The canonical server-side helper (`Bun.escapeHTML` since the adoption).
// Equivalent coverage to the old local copy — the apostrophe was already
// encoded, only the entity spelling differs (`&#x27;` vs `&#039;`) — so the
// duplicate table is gone.
import { escapeHtml, } from "../views/escape-html";
import type { ExportedAttachment, MessageData, } from "./types";

/**
 * Parse a stored `messages.attachments` JSON payload, keeping only entries
 * that carry an asset id. Invalid or empty payloads yield an empty list.
 * @param raw - stored JSON string
 * @returns attachment metadata in stored order
 */
export function parseStoredAttachments(raw: string | null,): ExportedAttachment[] {
  if (!raw) { return []; }
  const parsed = safeJsonParse<unknown>(raw,);
  if (!parsed.ok || !Array.isArray(parsed.value,)) { return []; }
  const out: ExportedAttachment[] = [];
  for (const entry of parsed.value) {
    if (!isRecord(entry,) || typeof entry.assetId !== "string" || entry.assetId === "") { continue; }
    out.push({
      assetId: entry.assetId,
      ...(typeof entry.order === "number" && Number.isFinite(entry.order,) ? { order: entry.order, } : {}),
      ...(typeof entry.caption === "string" ? { caption: entry.caption, } : {}),
      ...(typeof entry.label === "string" ? { label: entry.label, } : {}),
    },);
  }

  return out;
}

/**
 * @param chat
 * @param chat.name
 * @param chat.type
 * @param chat.mode
 * @param messages
 * @returns {string}
 */
export function formatMarkdown(chat: { name: string; type: string; mode: string }, messages: MessageData[],): string {
  const header = [
    `# ${chat.name}`,
    "",
    `> Exported from loop-lore on ${new Date().toISOString()}`,
    `> Chat type: ${chat.type} | Mode: ${chat.mode}`,
    "",
    "---",
    "",
  ].join("\n",);

  return messages.length > 0 ? `${header}\n${formatMessagesMarkdown(messages,)}` : header;
}

/**
 * Render just the message sections (author headings + verbatim content) —
 * the shared body of {@link formatMarkdown}, reused by negotiated markdown
 * reads so a page of messages renders exactly like an export section.
 * @param messages
 * @returns {string}
 */
export function formatMessagesMarkdown(messages: MessageData[],): string {
  const lines: string[] = [];

  let lastAuthor = "";
  for (const msg of messages) {
    const author = msg.display_name || msg.role;
    const roleLabel = msg.role === MessageRole.User ? "You" : author;

    if (roleLabel !== lastAuthor) {
      lines.push(`### ${roleLabel}`, "",);
    }

    lines.push(msg.content, "",);
    lastAuthor = roleLabel;
  }

  return lines.join("\n",);
}

/**
 * @param chat
 * @param chat.id
 * @param chat.name
 * @param chat.type
 * @param chat.mode
 * @param chat.created_at
 * @param chat.author_note
 * @param messages
 * @returns {string}
 */
export function formatJson(
  chat: { id: string; name: string; type: string; mode: string; created_at: string; author_note: string | null },
  messages: MessageData[],
): string {
  const sr = safeJsonStringify(
    {
      chat: {
        id: chat.id,
        name: chat.name,
        type: chat.type,
        mode: chat.mode,
        created_at: chat.created_at,
        author_note: chat.author_note,
      },
      messages: Array.from(messages, (m,) => ({
        id: m.id,
        role: m.role,
        author: m.display_name,
        content: m.content,
        created_at: m.created_at,
        model_id: m.model_id,
        token_count: m.token_count_total,
        ...(m.attachments && m.attachments.length > 0 ? { attachments: m.attachments, } : {}),
      }),),
      exported_at: new Date().toISOString(),
    },
    2,
  );

  return sr.ok ? sr.value : "{}";
}

/**
 * @param chat
 * @param chat.name
 * @param chat.type
 * @param chat.mode
 * @param messages
 * @returns {string}
 */
export function formatHtml(chat: { name: string; type: string; mode: string }, messages: MessageData[],): string {
  const messageHtml = Array.from(messages, (msg,) => {
    const author = msg.display_name || msg.role;
    const roleLabel = msg.role === MessageRole.User ? "You" : author;
    const roleClass = msg.role === MessageRole.User ? "user" : "assistant";
    const time = sqliteUtcToIso(msg.created_at,);

    return `
    <div class="message ${roleClass}">
      <div class="header">
        <span class="sender">${escapeHtml(roleLabel,)}</span>
        <span class="time"><time datetime="${time}" data-client-date="datetime">${time}</time></span>
      </div>
      <div class="content">${escapeHtml(renderShortcodes(msg.content,),)}</div>
    </div>`;
  },).join("\n",);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(chat.name,)}</title>
  <style>
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      max-width: 800px;
      margin: 0 auto;
      padding: 20px;
      background: #f5f5f5;
      color: #333;
    }
    h1 {
      color: #2c3e50;
      border-bottom: 2px solid #3498db;
      padding-bottom: 10px;
    }
    .info {
      color: #666;
      margin-bottom: 20px;
      font-size: 0.9em;
    }
    .messages {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .message {
      padding: 12px 16px;
      border-radius: 8px;
      max-width: 85%;
    }
    .message.user {
      background: #e3f2fd;
      align-self: flex-end;
      border-bottom-right-radius: 2px;
    }
    .message.assistant {
      background: #f3e5f5;
      align-self: flex-start;
      border-bottom-left-radius: 2px;
    }
    .header {
      display: flex;
      justify-content: space-between;
      margin-bottom: 6px;
      font-size: 0.85em;
    }
    .sender {
      font-weight: 600;
      color: #555;
    }
    .time {
      color: #999;
    }
    .content {
      white-space: pre-wrap;
      line-height: 1.5;
    }
    .footer {
      margin-top: 30px;
      padding-top: 15px;
      border-top: 1px solid #ddd;
      color: #999;
      font-size: 0.8em;
      text-align: center;
    }
  </style>
</head>
<body>
  <h1>${escapeHtml(chat.name,)}</h1>
  <div class="info">
    <p><strong>Chat type:</strong> ${escapeHtml(chat.type,)} | <strong>Mode:</strong> ${escapeHtml(chat.mode,)}</p>
    <p><strong>Exported:</strong> <time datetime="${new Date().toISOString()}">${new Date().toISOString()}</time></p>
  </div>
  <div class="messages">
    ${messageHtml}
  </div>
  <div class="footer">
    Exported from loop-lore
  </div>
</body>
</html>`;
}

/**
 * @param chat
 * @param chat.name
 * @param chat.type
 * @param chat.mode
 * @param messages
 * @returns {string}
 */
export function formatPlainText(
  chat: { name: string; type: string; mode: string },
  messages: MessageData[],
): string {
  const lines: string[] = [
    chat.name,
    `Type: ${chat.type} | Mode: ${chat.mode}`,
    `Exported: ${new Date().toISOString()}`,
    "",
    "---",
    "",
  ];

  for (const msg of messages) {
    const author = msg.display_name || msg.role;
    const roleLabel = msg.role === MessageRole.User ? "You" : author;
    const time = sqliteUtcToIso(msg.created_at,);

    lines.push(`[${roleLabel}] (${time})`, "", msg.content, "", "---", "",);
  }

  return lines.join("\n",);
}

/**
 * JSON Lines export: one compact JSON object per message, each line
 * newline-terminated. Line schema: `{ id, role, name, content, timestamp,
 * status }` where `timestamp` is ISO 8601 and `status` is always
 * `"confirmed"` because only confirmed, visible messages are exported.
 * @param messages
 * @returns {string}
 */
export function formatJsonl(messages: MessageData[],): string {
  const lines: string[] = [];
  for (const msg of messages) {
    const line = safeJsonStringify({
      id: msg.id,
      role: msg.role,
      name: msg.display_name ?? msg.role,
      content: msg.content,
      timestamp: sqliteUtcToIso(msg.created_at,),
      status: "confirmed",
    },);

    if (line.ok) { lines.push(line.value,); }
  }

  return lines.length > 0 ? `${lines.join("\n",)}\n` : "";
}
