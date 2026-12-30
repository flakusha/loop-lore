// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared OpenWebUI message helpers used by both the JSON normalizer and the
 * DB-snapshot chat extractor so both entry points map rows identically.
 */
import { MessageRole, } from "../../db/enums";
import { isRecord, } from "../../utils";

/**
 * @param value - untrusted JSON value
 * @returns the value when it is a string, else null
 */
export function stringField(value: unknown,): string | null {
  return typeof value === "string" ? value : null;
}

/** @returns the first non-empty string value from a candidate list. */
export function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim() !== "") { return value; }
  }

  return null;
}

/** @returns message content text and whether unsupported blocks were seen. */
export function readOpenWebUiContent(value: unknown,): { content: string | null; sawUnsupportedBlock: boolean } {
  if (typeof value === "string") { return { content: value, sawUnsupportedBlock: false, }; }
  if (Array.isArray(value,)) {
    let sawUnsupportedBlock = false;
    const parts: string[] = [];
    for (const block of value) {
      if (typeof block === "string") {
        parts.push(block,);
        continue;
      }

      if (!isRecord(block,)) {
        sawUnsupportedBlock = true;
        continue;
      }

      const type = stringField(block.type,);
      if (type === "reasoning" || type === "function_call" || type === "function_call_output") {
        sawUnsupportedBlock = true;
        continue;
      }

      if (type === "text" || type === "message" || type === null) {
        const text = stringField(block.text,) ?? stringField(block.content,);
        if (text !== null) {
          parts.push(text,);
          continue;
        }
      }

      sawUnsupportedBlock = true;
    }

    if (parts.length > 0) { return { content: parts.join("",), sawUnsupportedBlock, }; }
    return { content: null, sawUnsupportedBlock, };
  }

  if (isRecord(value,)) {
    const text = stringField(value.text,) ?? stringField(value.content,);
    if (text !== null) { return { content: text, sawUnsupportedBlock: false, }; }
  }

  return { content: null, sawUnsupportedBlock: false, };
}

/** @returns a normalized role, or null when the row should be skipped. */
export function normalizeOpenWebUiRole(roleRaw: unknown,): { role: MessageRole; isUser: boolean } | null {
  if (typeof roleRaw !== "string" || roleRaw.trim() === "") { return null; }
  const role = roleRaw.trim().toLowerCase();
  if (role === "user") { return { role: MessageRole.User, isUser: true, }; }
  if (role === "assistant") { return { role: MessageRole.Assistant, isUser: false, }; }
  if (role === "system") { return { role: MessageRole.System, isUser: false, }; }
  return null;
}
