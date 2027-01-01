// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 438
// Cohesive TUI chat-settings slash-command surface; command parsing, tracking and rendering stay together.

/**
 * Client-side TUI commands for chat lifecycle/settings + security surfaces.
 * Dispatched from the chat input like the branch verbs (branch-commands.ts).
 * Chat-scoped verbs need an active chat; `/join`, `/remind`, `/reminders`,
 * `/keys` and `/encryption` do not.
 *
 * Destructive verbs require a trailing `confirm` token (no fetch otherwise):
 * `/transfer`, `/convert-group`, `/delete-chat`, `/owners remove`,
 * `/invite revoke`, `/keys rotate`, `/keys revoke`.
 */
import { toDate, } from "../../utils/date";
import {
  createKey,
  listKeys,
  loadEncryptionStatus,
  revokeKey,
  rotateKey,
} from "../security-api";
import { type CommandDescriptor, } from "./api";
import {
  addOwner,
  cancelReminder,
  cancelScheduled,
  clearBackground,
  convertToGroup,
  createInvite,
  createReminder,
  createScheduled,
  deleteChat,
  getBackground,
  joinByCode,
  listBackgrounds,
  listInvites,
  loadContext,
  loadOwners,
  loadPromptSections,
  loadReminders,
  loadScheduled,
  removeOwner,
  renameChat,
  revokeInvite,
  setBackground,
  type SettingsRow,
  transferOwnership,
} from "./chat-settings-api";
import type { ChatHost, } from "./types";

/** Client-only commands this module adds to the completion/help strip. */
export const CHAT_SETTINGS_COMMANDS: CommandDescriptor[] = [
  { name: "rename", descriptionKey: "commands.rename", },
  { name: "scheduled", descriptionKey: "commands.scheduled", },
  { name: "remind", descriptionKey: "commands.remind", },
  { name: "reminders", descriptionKey: "commands.reminders", },
  { name: "context", descriptionKey: "commands.context", },
  { name: "prompt-sections", descriptionKey: "commands.prompt-sections", },
  { name: "owners", descriptionKey: "commands.owners", },
  { name: "transfer", descriptionKey: "commands.transfer", },
  { name: "invite", descriptionKey: "commands.invite", },
  { name: "join", descriptionKey: "commands.join", },
  { name: "background", descriptionKey: "commands.background", },
  { name: "convert-group", descriptionKey: "commands.convert-group", },
  { name: "delete-chat", descriptionKey: "commands.delete-chat", },
];

/** Key-management / encryption commands (registered alongside the above). */
export const SECURITY_COMMANDS: CommandDescriptor[] = [
  { name: "keys", descriptionKey: "commands.keys", },
  { name: "encryption", descriptionKey: "commands.encryption", },
];

/** Both descriptor lists, for one-shot registration by the orchestrator. */
export const CHAT_SETTINGS_SECURITY_COMMANDS: CommandDescriptor[] = [
  ...CHAT_SETTINGS_COMMANDS,
  ...SECURITY_COMMANDS,
];

type AnyResult<T,> = { ok: true; data: T } | { ok: false; error: string; status?: number };

/** Render one command result as a system row (or an error line). */
function report<T,>(host: ChatHost, result: AnyResult<T>, format: (data: T,) => string,): void {
  if (!result.ok) {
    host.showError(result.error,);
    return;
  }

  host.addMessage({ id: crypto.randomUUID(), role: "system", content: format(result.data,), },);
}

/**
 * Parse a client-supplied ISO instant.
 * @param text - raw token
 * @returns canonical ISO string, or null when unparseable
 */
export function parseIsoInstant(text: string,): string | null {
  if (!/^\d{4}-\d{2}-\d{2}/.test(text,)) { return null; }

  const date = toDate(text,);

  return Number.isNaN(date.getTime(),) ? null : date.toISOString();
}

/** Last token is the literal `confirm` gate for destructive verbs. */
function confirmed(parts: string[],): boolean {
  return parts[parts.length - 1] === "confirm";
}

/** Stringify one row field for display. */
function field(row: SettingsRow, key: string,): string {
  const value = row[key];
  return value === undefined || value === null ? "" : String(value,);
}

/** Numbered rows over loosely-shaped list rows (the `/switch <n>` vocabulary). */
function numberedRows(rows: SettingsRow[], label: (row: SettingsRow,) => string,): string {
  if (rows.length === 0) { return "(none)"; }
  return rows.map((row, index,) => `${index + 1}. ${label(row,)}`).join("\n",);
}

/** Resolve `<n|id>` against a fetched list (numbers are 1-based row handles). */
function resolveRow<T extends SettingsRow,>(rows: T[], token: string, idKey: string,): T | undefined {
  if (/^\d+$/.test(token,)) { return rows[Number(token,) - 1]; }
  return rows.find((row,) => field(row, idKey,) === token || field(row, "id",) === token);
}

/** Flat `key: value` lines for object payloads (context / prompt previews). */
function summaryLines(payload: SettingsRow,): string {
  const lines = Object.entries(payload,)
    .filter(([, value,],) => value !== undefined && value !== null && typeof value !== "object")
    .map(([key, value,],) => `${key}: ${String(value,)}`);

  return lines.length > 0 ? lines.join("\n",) : "(no data)";
}

/**
 * Handle the chat-settings/security slash verbs.
 * @param host - chat widget host (chat id, token, transcript sinks)
 * @param text - trimmed input starting with `/`
 * @returns true when the text was one of these commands
 */
export async function dispatchChatSettingsCommand(host: ChatHost, text: string,): Promise<boolean> {
  const parts = text.split(/\s+/,).filter((part,) => part.length > 0);
  const name = parts[0]?.slice(1,);
  const known = [
    "rename",
    "scheduled",
    "remind",
    "reminders",
    "context",
    "prompt-sections",
    "owners",
    "transfer",
    "invite",
    "join",
    "background",
    "convert-group",
    "delete-chat",
    "keys",
    "encryption",
  ];

  if (!name || !known.includes(name,)) { return false; }

  const chatScoped = !["remind", "reminders", "keys", "encryption",].includes(name,) && name !== "join";
  if (chatScoped && !host.chatId) {
    host.showError("No active chat. Create or select a chat first.",);
    return true;
  }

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

  if (name === "rename") {
    const newName = parts.slice(1,).join(" ",);
    if (!newName) {
      host.showError("Usage: /rename <name>",);
      return true;
    }

    const result = await renameChat({ ...base, name: newName, },);
    report(host, result, () => `Renamed chat to "${newName}".`,);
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

  if (name === "owners") {
    const action = parts[1] ?? "list";
    if (action === "add") {
      const actorId = parts[2];
      if (!actorId) {
        host.showError("Usage: /owners add <userId>",);
        return true;
      }

      const result = await addOwner({ ...base, actorId, reason: parts.slice(3,).join(" ",) || undefined, },);
      report(host, result, () => `Owner added: ${actorId}.`,);
      return true;
    }

    if (action === "remove") {
      const userId = parts[2];
      if (!userId || !confirmed(parts,)) {
        host.showError("Usage: /owners remove <userId> confirm",);
        return true;
      }

      const result = await removeOwner({ ...base, userId, },);
      report(host, result, () => `Owner removed: ${userId}.`,);
      return true;
    }

    const result = await loadOwners(base,);
    report(host, result, (data,) =>
      data.owners.length > 0
        ? data.owners.map((owner, index,) => `${index + 1}. ${owner}`).join("\n",)
        : "(no owners)",);

    return true;
  }

  if (name === "transfer") {
    const newOwnerId = parts[1];
    if (!newOwnerId || !confirmed(parts,)) {
      host.showError("Usage: /transfer <userId> confirm",);
      return true;
    }

    const result = await transferOwnership({ ...base, newOwnerId, },);
    report(host, result, () => `Ownership transferred to ${newOwnerId}.`,);
    return true;
  }

  if (name === "invite") {
    const action = parts[1] ?? "list";
    if (action === "revoke") {
      const inviteId = parts[2];
      if (!inviteId || !confirmed(parts,)) {
        host.showError("Usage: /invite revoke <inviteId> confirm",);
        return true;
      }

      const result = await revokeInvite({ ...base, inviteId, },);
      report(host, result, () => `Invite ${inviteId} revoked.`,);
      return true;
    }

    if (action === "create") {
      const result = await createInvite(base,);
      report(host, result, (data,) => `Invite created: ${field(data, "code",) || field(data, "id",)}`,);
      return true;
    }

    const result = await listInvites(base,);
    report(host, result, (rows,) => numberedRows(rows, (row,) => `${field(row, "id",)} ${field(row, "code",)}`,),);
    return true;
  }

  if (name === "background") {
    const action = parts[1] ?? "show";
    if (action === "list") {
      const result = await listBackgrounds({ sessionToken: host.sessionToken, },);
      report(host, result, (rows,) => numberedRows(rows, (row,) => `${field(row, "id",)} ${field(row, "name",)}`,),);
      return true;
    }

    if (action === "set") {
      const token = parts[2];
      if (!token) {
        host.showError("Usage: /background set <n|id> — run /background list for the catalog.",);
        return true;
      }

      let backgroundId = token;
      if (/^\d+$/.test(token,)) {
        const listed = await listBackgrounds({ sessionToken: host.sessionToken, },);
        if (!listed.ok) {
          host.showError(listed.error,);
          return true;
        }

        const row = resolveRow(listed.data, token, "id",);
        if (!row) {
          host.showError(`No background "${token}" — run /background list for the catalog.`,);
          return true;
        }

        backgroundId = field(row, "id",);
      }

      const result = await setBackground({ ...base, backgroundId, },);
      report(host, result, () => `Background set to ${backgroundId}.`,);
      return true;
    }

    if (action === "clear") {
      const result = await clearBackground(base,);
      report(host, result, () => "Background cleared.",);
      return true;
    }

    const result = await getBackground(base,);
    report(
      host,
      result,
      (data,) =>
        data === null ? "No background assigned." : `Background: ${field(data, "name",) || field(data, "id",)}`,
    );

    return true;
  }

  if (name === "convert-group") {
    if (!confirmed(parts,)) {
      host.showError("Usage: /convert-group confirm",);
      return true;
    }

    const result = await convertToGroup(base,);
    report(host, result, (data,) => `Converted to group chat ${field(data, "chatId",) || chatId}.`,);
    return true;
  }

  if (name === "delete-chat") {
    if (!confirmed(parts,)) {
      host.showError("Usage: /delete-chat confirm",);
      return true;
    }

    const result = await deleteChat(base,);
    report(host, result, () => "Chat deleted.",);
    return true;
  }

  if (name === "keys") {
    const action = parts[1] ?? "list";
    if (action === "create") {
      const keyName = parts.slice(2,).join(" ",);
      if (!keyName) {
        host.showError("Usage: /keys create <name>",);
        return true;
      }

      const result = await createKey({ name: keyName, sessionToken: host.sessionToken, },);
      // Render explicit non-secret fields only — never the raw payload.
      report(host, result, (data,) => `Key created: ${data.id} (${data.name}, ${data.status})`,);
      return true;
    }

    if (action === "rotate") {
      if (!confirmed(parts,)) {
        host.showError("Usage: /keys rotate confirm",);
        return true;
      }

      const result = await rotateKey({ sessionToken: host.sessionToken, },);
      report(host, result, (data,) => `Primary key rotated: ${data.id}.`,);
      return true;
    }

    if (action === "revoke") {
      const id = parts[2];
      if (!id || !confirmed(parts,)) {
        host.showError("Usage: /keys revoke <id> confirm",);
        return true;
      }

      const result = await revokeKey({ id, sessionToken: host.sessionToken, },);
      report(host, result, (data,) => `Key revoked: ${data.id}.`,);
      return true;
    }

    const result = await listKeys({ sessionToken: host.sessionToken, },);
    report(host, result, (data,) =>
      data.keys.length > 0
        ? data.keys.map((key, index,) => `${index + 1}. ${key.id} ${key.name} (${key.status})`).join("\n",)
        : "(no keys)",);

    return true;
  }

  // name === "encryption" (migrate/verify have no server route — see security-api.ts)
  if (parts[1] === "migrate" || parts[1] === "verify") {
    host.showError("Encryption migrate/verify is not available: the server exposes no such route.",);
    return true;
  }

  const result = await loadEncryptionStatus({ sessionToken: host.sessionToken, },);
  report(
    host,
    result,
    (data,) =>
      `Encryption ${data.encryptionEnabled ? "enabled" : "disabled"}; anonymous mode ${
        data.anonymousMode ? "on" : "off"
      }.`,
  );

  return true;
}
