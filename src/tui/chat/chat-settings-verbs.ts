// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat-scoped scheduling/recall and preview verbs for the chat-settings
 * commands (`/join`, `/scheduled`, `/remind`, `/reminders`, `/context`,
 * `/prompt-sections`), moved verbatim out of `chat-settings-commands.ts` so
 * the dispatcher stays under the size budget. Called from
 * `dispatchChatSettingsCommand`; no import cycle (this module never imports
 * it).
 */
import {
  cancelReminder,
  cancelScheduled,
  createReminder,
  createScheduled,
  joinByCode,
  loadContext,
  loadPromptSections,
  loadReminders,
  loadScheduled,
} from "./chat-settings-api";
import {
  field,
  numberedRows,
  parseIsoInstant,
  report,
  resolveRow,
  summaryLines,
} from "./chat-settings-format";
import type { SettingsRow, } from "./chat-settings-transport";
import type { ChatHost, } from "./types";

/**
 * Handle the join/scheduled/remind/reminders/context/prompt-sections verbs.
 * @param host - chat widget host (chat id, token, transcript sinks)
 * @param parts - whitespace-split input tokens
 * @param name - the slash verb (without the leading `/`)
 * @returns true when the verb was one of these commands
 */
export async function dispatchScheduledVerbs(
  host: ChatHost,
  parts: string[],
  name: string,
): Promise<boolean> {
  const chatId = host.chatId ?? "";
  const base = { chatId, sessionToken: host.sessionToken, };

  if (name === "join") {
    const code = parts[1];
    if (!code) {
      host.showError("Usage: /join <code>",);
      return true;
    }

    const result = await joinByCode({ code, sessionToken: host.sessionToken, },);
    report(host, result, (data,) => `Joined chat ${data.chatId}${data.alreadyMember ? " (already a member)" : ""}.`,);
    return true;
  }

  if (name === "scheduled") {
    if (parts[1] === "cancel") {
      const token = parts[2];
      if (!token) {
        host.showError("Usage: /scheduled cancel <n|id>",);
        return true;
      }

      let id = token;
      if (/^\d+$/.test(token,)) {
        const listed = await loadScheduled(base,);
        if (!listed.ok) {
          host.showError(listed.error,);
          return true;
        }

        const row = resolveRow(listed.data, token, "id",);
        if (!row) {
          host.showError(`No scheduled message "${token}" — run /scheduled for the list.`,);
          return true;
        }

        id = field(row, "id",);
      }

      const result = await cancelScheduled({ ...base, scheduledId: id, },);
      report(host, result, () => `Scheduled message ${id} cancelled.`,);
      return true;
    }

    if (parts.length === 1) {
      const result = await loadScheduled(base,);
      report(
        host,
        result,
        (rows,) =>
          numberedRows(rows, (row,) => `${field(row, "sendAt",) || field(row, "send_at",)} ${field(row, "body",)}`,),
      );

      return true;
    }

    const sendAt = parseIsoInstant(parts[1] ?? "",);
    const body = parts.slice(2,).join(" ",);
    if (!sendAt || !body) {
      host.showError("Usage: /scheduled <ISO-time> <message…>  (e.g. /scheduled 2026-01-01T09:00:00Z hello)",);
      return true;
    }

    const result = await createScheduled({ ...base, body, sendAt, },);
    report(host, result, () => `Scheduled for ${sendAt}: ${body}`,);
    return true;
  }

  if (name === "remind") {
    const remindAt = parseIsoInstant(parts[1] ?? "",);
    const messageId = parts[2];
    if (!remindAt || !messageId) {
      host.showError("Usage: /remind <ISO-time> <messageId>",);
      return true;
    }

    const result = await createReminder({ messageId, remindAt, sessionToken: host.sessionToken, },);
    report(host, result, () => `Reminder set for ${remindAt} on message ${messageId}.`,);
    return true;
  }

  if (name === "reminders") {
    if (parts[1] === "cancel") {
      const token = parts[2];
      if (!token) {
        host.showError("Usage: /reminders cancel <n|id>",);
        return true;
      }

      let id = token;
      if (/^\d+$/.test(token,)) {
        const listed = await loadReminders({ sessionToken: host.sessionToken, },);
        if (!listed.ok) {
          host.showError(listed.error,);
          return true;
        }

        const row = resolveRow(listed.data, token, "id",);
        if (!row) {
          host.showError(`No reminder "${token}" — run /reminders for the list.`,);
          return true;
        }

        id = field(row, "id",);
      }

      const result = await cancelReminder({ id, sessionToken: host.sessionToken, },);
      report(host, result, () => `Reminder ${id} cancelled.`,);
      return true;
    }

    const result = await loadReminders({ sessionToken: host.sessionToken, },);
    report(
      host,
      result,
      (rows,) =>
        numberedRows(
          rows,
          (row,) =>
            `${field(row, "remindAt",) || field(row, "remind_at",)} ${
              field(row, "messageId",) || field(row, "message_id",)
            }`,
        ),
    );

    return true;
  }

  if (name === "context") {
    const result = await loadContext(base,);
    report(host, result, (data,) => summaryLines(data,),);
    return true;
  }

  if (name === "prompt-sections") {
    const result = await loadPromptSections({ ...base, actorId: parts[1], },);
    report(host, result, (data,) => {
      const sections = data.sections;
      if (Array.isArray(sections,)) {
        const rows = numberedRows(
          sections as SettingsRow[],
          (row,) =>
            `${field(row, "name",)} tokens=${field(row, "tokens",)} chars=${field(row, "chars",)}${
              field(row, "dropped",) === "true" ? " (dropped)" : ""
            }`,
        );

        return `${rows}\n${
          summaryLines(Object.fromEntries(Object.entries(data,).filter(([key,],) => key !== "sections"),),)
        }`;
      }

      return summaryLines(data,);
    },);

    return true;
  }

  return false;
}
