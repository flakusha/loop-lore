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
import {
} from "../security-api";
import { type CommandDescriptor, } from "./api";
import {
  addOwner,
  clearBackground,
  convertToGroup,
  createInvite,
  deleteChat,
  getBackground,
  listBackgrounds,
  listInvites,
  loadOwners,
  removeOwner,
  renameChat,
  revokeInvite,
  setBackground,
  transferOwnership,
} from "./chat-settings-api";
import type { ChatHost, } from "./types";

import { confirmed, field, numberedRows, report, resolveRow, } from "./chat-settings-format";
import { dispatchSecurityCommand, } from "./chat-settings-security";
import { dispatchScheduledVerbs, } from "./chat-settings-verbs";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 438
// Cohesive TUI chat-settings slash-command surface; command parsing, tracking and rendering stay together.
/**
 * Client-side TUI commands for chat lifecycle/settings + security surfaces.
 * Dispatched from the chat input like the branch verbs (branch-commands.ts).
 * `/keys` and `/encryption` do not.
 *
 * Destructive verbs require a trailing `confirm` token (no fetch otherwise):
 * `/invite revoke`, `/keys rotate`, `/keys revoke`.
 */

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

  if (await dispatchScheduledVerbs(host, parts, name,)) { return true; }
  if (await dispatchSecurityCommand(host, parts, name,)) { return true; }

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

  return true;
}

export { parseIsoInstant, } from "./chat-settings-format";
