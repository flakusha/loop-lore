// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Client-side TUI commands for the shipped branch / party-split routes.
 * They are dispatched from the chat input before a plain message send, the
 * same way `/image` and `/upload` are handled in `chat/index.ts`.
 */
import { safeJsonParse, } from "../../utils";
import { parseIntOr, } from "../../utils/parse-number";
import {
  type BranchListData,
  type BranchResult,
  createBranch,
  createSideChannel,
  listBranches,
  listSideChannels,
  mergeBranch,
  reuniteChats,
  type SideChannelListData,
  splitChat,
  switchActiveBranch,
} from "./branch-api";
import type { ChatHost, } from "./types";

/** Render one command result as a system row (or an error line). */
function report<T,>(host: ChatHost, result: BranchResult<T>, format: (data: T,) => string,): void {
  if (!result.ok) {
    host.showError(result.error,);
    return;
  }

  host.addMessage({ id: crypto.randomUUID(), role: "system", content: format(result.data,), },);
}

/** TUI help for the branch verbs; delete stays on the web. */
const BRANCH_HELP = [
  "Branch commands:",
  "  /fork <messageId> [name] — create a branch",
  "  /branches — list branches (numbered rows for /switch)",
  "  /switch <n|name|id> — switch the active branch",
  "  /split <json> — split into per-branch chats",
  "  /reunite <secondaryChatId> — reunite a chat",
  "  /side — list side channels; /side <name> — create one",
  "  /branch help — show this text",
  "Delete is web-only; /branch merge works here.",
].join("\n",);

/**
 * Render branch rows. Numbers are the `/switch <n>` selection handles.
 * @param data - branch list payload
 * @param numbered - prefix each row with its 1-based position
 * @returns transcript text
 */
function branchRows(data: BranchListData, numbered: boolean,): string {
  const rows = data.branches.map((branch, index,) => {
    const prefix = numbered ? `${index + 1}. ` : "";
    const marker = branch.isActive ? "*" : " ";
    return `${prefix}${marker} ${branch.id} ${branch.name} (${branch.messageCount} messages)`;
  },);

  if (rows.length === 0) { return "No branches yet."; }
  const hint = numbered ? "\nUse /switch <n|name|id> to change the active branch." : "";
  return `Branches:\n${rows.join("\n",)}${hint}`;
}

/**
 * Render side channels with the same numbered-row vocabulary.
 * @param data - side-channel list payload
 * @returns transcript text
 */
function sideRows(data: SideChannelListData,): string {
  if (data.sideChannels.length === 0) { return "No side channels yet."; }
  const rows = data.sideChannels.map((channel, index,) => `${index + 1}. ${channel.name} (${channel.id})`);
  return `Side channels:\n${rows.join("\n",)}`;
}

/**
 * Handle the branch/side-channel slash verbs: `/branch`, `/fork`,
 * `/branches`, `/switch`, `/split`, `/reunite` and `/side`.
 * @param host - chat widget host (chat id, token, transcript sinks)
 * @param text - trimmed input starting with `/`
 * @returns true when the text was one of these commands
 */
export async function dispatchBranchCommand(host: ChatHost, text: string,): Promise<boolean> {
  const parts = text.split(/\s+/,);
  const name = parts[0]?.slice(1,);
  if (
    name !== "branch" && name !== "fork" && name !== "branches" && name !== "switch" &&
    name !== "split" && name !== "reunite" && name !== "side"
  ) { return false; }

  if (!host.chatId) {
    host.showError("No active chat. Create or select a chat first.",);
    return true;
  }

  const base = { chatId: host.chatId, sessionToken: host.sessionToken, };

  if (name === "branches") {
    const result = await listBranches(base,);
    report(host, result, (data,) => branchRows(data, true,),);
    return true;
  }

  if (name === "switch") {
    const token = parts.slice(1,).join(" ",);
    if (!token) {
      host.showError("Usage: /switch <n|name|id> — run /branches for the list.",);
      return true;
    }

    const listed = await listBranches(base,);
    if (!listed.ok) {
      host.showError(listed.error,);
      return true;
    }

    const match = /^\d+$/.test(token,)
      ? listed.data.branches[parseIntOr(token, 0,) - 1]
      : listed.data.branches.find((branch,) => branch.id === token || branch.name === token);

    if (!match) {
      host.showError(`No branch "${token}" — run /branches for the list.`,);
      return true;
    }

    const result = await switchActiveBranch({ ...base, branchId: match.id, },);
    report(host, result, (data,) => `Active branch: ${data.activeBranchId}.`,);
    return true;
  }

  if (name === "fork") {
    const messageId = parts[1];
    if (!messageId) {
      host.showError("Usage: /fork <messageId> [name]",);
      return true;
    }

    const result = await createBranch({ ...base, messageId, name: parts.slice(2,).join(" ",) || undefined, },);
    report(host, result, (data,) => `Branch ${data.branch.name} (${data.branch.id}) created.`,);
    return true;
  }

  if (name === "side") {
    const sideName = parts.slice(1,).join(" ",);
    if (sideName === "") {
      const result = await listSideChannels(base,);
      report(host, result, (data,) => sideRows(data,),);
      return true;
    }

    const result = await createSideChannel({ ...base, name: sideName, },);
    report(host, result, (data,) => `Side channel ${sideName} (${data.id}) created.`,);
    return true;
  }

  if (name === "branch") {
    const action = parts[1] ?? "list";
    if (action === "help") {
      host.addMessage({ id: crypto.randomUUID(), role: "system", content: BRANCH_HELP, },);
      return true;
    }

    if (action === "create") {
      const messageId = parts[2];
      if (!messageId) {
        host.showError("Usage: /branch create <messageId> [name]",);
        return true;
      }

      const result = await createBranch({ ...base, messageId, name: parts.slice(3,).join(" ",) || undefined, },);
      report(host, result, (data,) => `Branch ${data.branch.name} (${data.branch.id}) created.`,);
      return true;
    }

    if (action === "merge") {
      const branchId = parts[2];
      if (!branchId) {
        host.showError("Usage: /branch merge <branchId> [intoBranchId]",);
        return true;
      }

      const result = await mergeBranch({ ...base, branchId, intoBranchId: parts[3], },);
      report(
        host,
        result,
        (data,) =>
          `Merged ${data.sourceBranchId} into ${data.targetBranchId}: ${data.movedMessageIds.length} messages moved.`,
      );

      return true;
    }

    const result = await listBranches(base,);
    report(host, result, (data,) => branchRows(data, false,),);

    return true;
  }

  if (name === "split") {
    const raw = parts.slice(1,).join(" ",);
    const parsed = safeJsonParse<{ name?: string; locationId: string; actorIds: string[] }[]>(raw,);
    if (!parsed.ok) {
      host.showError('Usage: /split [{"locationId":"...","actorIds":["..."]}]',);
      return true;
    }

    if (
      !Array.isArray(parsed.value,) || parsed.value.length === 0 ||
      parsed.value.some((b,) => typeof b?.locationId !== "string" || !Array.isArray(b?.actorIds,))
    ) {
      host.showError("Invalid split: each branch needs locationId and actorIds.",);
      return true;
    }

    const branches = parsed.value;

    const result = await splitChat({ ...base, branches, },);
    report(host, result, (data,) => `Split into ${data.branches.map((b,) => b.chatId).join(", ",)}.`,);
    return true;
  }

  const secondaryChatId = parts[1];
  if (!secondaryChatId) {
    host.showError("Usage: /reunite <secondaryChatId>",);
    return true;
  }

  const result = await reuniteChats({ ...base, secondaryChatId, },);
  report(host, result, (data,) => `Reunited ${data.mergedMessageCount} messages.`,);
  return true;
}
