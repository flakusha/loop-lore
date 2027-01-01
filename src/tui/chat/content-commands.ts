// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 404
// Cohesive TUI content/asset command dispatcher; the command set and its dispatch share one surface.
/**
 * Client-side TUI commands for the content/asset surfaces (tags,
 * face-anchor, matte, review queue, GIF, RAG docs, templates, personas,
 * analytics, proactive, builder chains, blog). Dispatch mirrors
 * branch-commands: read-first, destructive verbs need a trailing `confirm`.
 * The orchestrator registers `CONTENT_COMMANDS` + `dispatchContentCommand`.
 */
import { safeJsonParse, } from "../../utils";
import { parseIntOr, } from "../../utils/parse-number";
import {
  addAssetTag,
  checkProactive,
  type ContentResult,
  type ContentRow,
  deleteRagDocument,
  dismissTagProposition,
  enqueueMatte,
  getAnalyticsOverview,
  getFaceAnchor,
  getMatteStatus,
  listAssetTags,
  listBlogPosts,
  listBuilderChains,
  listPersonas,
  listProactiveConfigs,
  listRagDocuments,
  listReviewQueue,
  listTagPropositions,
  listTemplates,
  reindexRagDocument,
  removeAssetTag,
  renameAssetTag,
  searchGifs,
  validateBuilderGraph,
} from "../content-api";
import type { CommandDescriptor, } from "./api";
import type { ChatHost, } from "./types";

/** Slash descriptors for the content verbs (orchestrator wires these in). */
export const CONTENT_COMMANDS: CommandDescriptor[] = [
  { name: "tags", descriptionKey: "commands.tags", },
  { name: "face-anchor", descriptionKey: "commands.faceAnchor", },
  { name: "matte", descriptionKey: "commands.matte", },
  { name: "review-queue", descriptionKey: "commands.reviewQueue", },
  { name: "gif", descriptionKey: "commands.gif", },
  { name: "rag-docs", descriptionKey: "commands.ragDocs", },
  { name: "templates", descriptionKey: "commands.templates", },
  { name: "personas", descriptionKey: "commands.personas", },
  { name: "analytics", descriptionKey: "commands.analytics", },
  { name: "proactive", descriptionKey: "commands.proactive", },
  { name: "chains", descriptionKey: "commands.chains", },
  { name: "blog", descriptionKey: "commands.blog", },
];

const CONTENT_NAMES: Record<string, true> = {
  tags: true,
  "face-anchor": true,
  matte: true,
  "review-queue": true,
  gif: true,
  "rag-docs": true,
  templates: true,
  personas: true,
  analytics: true,
  proactive: true,
  chains: true,
  blog: true,
};

/** @param host - chat widget host */
function system(host: ChatHost, content: string,): void {
  host.addMessage({ id: crypto.randomUUID(), role: "system", content, },);
}

/** Render one result as a system row (or an error line). */
function report<T,>(host: ChatHost, result: ContentResult<T>, format: (data: T,) => string,): void {
  if (!result.ok) {
    host.showError(result.error,);
    return;
  }

  system(host, format(result.data,),);
}

/**
 * Unavailable states (501/503/422/404 feature-gated) render inline as a
 * system row, never as an error. Returns true when it handled the result.
 * @param host - chat widget host
 * @param result - failed result
 * @param label - surface label for the inline line
 */
function reportUnavailable<T,>(host: ChatHost, result: ContentResult<T>, label: string,): boolean {
  if (result.ok) { return false; }
  if (result.status === 501 || result.status === 503 || result.status === 422 || result.status === 404) {
    system(host, `${label} unavailable: ${result.error}`,);
    return true;
  }

  return false;
}

/** @param row - server row */
function field(row: ContentRow, ...keys: string[]): string {
  for (const key of keys) {
    const value: unknown = row[key];
    if (typeof value === "string" && value) { return value; }
    if (typeof value === "number") { return String(value,); }
  }

  return "";
}

/** @param rows - server rows */
function numberedRows(rows: ContentRow[], empty: string, format: (row: ContentRow,) => string,): string {
  if (rows.length === 0) { return empty; }
  return rows.map((row, index,) => `${index + 1}. ${format(row,)}`).join("\n",);
}

/** @param args - tokens after the verb */
function hasConfirm(args: string[],): boolean {
  return args[args.length - 1] === "confirm";
}

/**
 * Handle the content slash verbs.
 * @param host - chat widget host (chat id, token, transcript sinks)
 * @param text - trimmed input starting with `/`
 * @returns true when the text was one of these commands
 */
export async function dispatchContentCommand(host: ChatHost, text: string,): Promise<boolean> {
  const parts = text.trim().split(/\s+/,).filter(Boolean,);
  const name = parts[0]?.slice(1,) ?? "";
  if (CONTENT_NAMES[name] !== true) { return false; }

  const token = host.sessionToken;
  const rest = parts.slice(1,);

  if (name === "tags") {
    const assetId = rest[0];
    if (!assetId) {
      host.showError(
        "Usage: /tags <assetId> [add <tag> [global confirm] | remove <tag> [global] confirm | rename <old> <new> [global confirm] | dismiss <tag>]",
      );

      return true;
    }

    const action = rest[1];
    if (action === "add") {
      const tag = rest[2];
      const global = rest.includes("global",);
      if (!tag) {
        host.showError("Usage: /tags <assetId> add <tag> [global confirm]",);
        return true;
      }

      if (global && !hasConfirm(rest,)) {
        host.showError("Global tags need confirm: append `confirm`.",);
        return true;
      }

      report(
        host,
        await addAssetTag({ assetId, tag, scope: global ? "global" : "user", sessionToken: token, },),
        () => `Tag ${tag} added.`,
      );

      return true;
    }

    if (action === "remove") {
      const tag = rest[2];
      const global = rest.includes("global",);
      if (!tag || !hasConfirm(rest,)) {
        host.showError("Usage: /tags <assetId> remove <tag> [global] confirm",);
        return true;
      }

      report(
        host,
        await removeAssetTag({ assetId, tag, scope: global ? "global" : "user", sessionToken: token, },),
        () => `Tag ${tag} removed.`,
      );

      return true;
    }

    if (action === "rename") {
      const oldTag = rest[2];
      const newTag = rest[3];
      const global = rest.includes("global",);
      if (!oldTag || !newTag) {
        host.showError("Usage: /tags <assetId> rename <old> <new> [global confirm]",);
        return true;
      }

      if (global && !hasConfirm(rest,)) {
        host.showError("Global tags need confirm: append `confirm`.",);
        return true;
      }

      report(
        host,
        await renameAssetTag({ assetId, oldTag, newTag, scope: global ? "global" : "user", sessionToken: token, },),
        () => `Tag ${oldTag} renamed to ${newTag}.`,
      );

      return true;
    }

    if (action === "dismiss") {
      const tag = rest[2];
      if (!tag) {
        host.showError("Usage: /tags <assetId> dismiss <tag>",);
        return true;
      }

      report(
        host,
        await dismissTagProposition({ assetId, tag, sessionToken: token, },),
        () => `Proposition ${tag} dismissed.`,
      );

      return true;
    }

    const tags = await listAssetTags({ assetId, sessionToken: token, },);
    if (!tags.ok) {
      host.showError(tags.error,);
      return true;
    }

    const props = await listTagPropositions({ assetId, sessionToken: token, },);
    const tagLine = tags.data.map((t,) => `${t.tag} (${t.scope})`).join(", ",) || "none";
    const propLine = props.ok ? props.data.map((p,) => p.tag).join(", ",) || "none" : "unavailable";
    system(host, `Tags: ${tagLine}\nProposed: ${propLine}`,);
    return true;
  }

  if (name === "face-anchor") {
    const assetId = rest[0];
    if (!assetId) {
      host.showError("Usage: /face-anchor <assetId>",);
      return true;
    }

    const result = await getFaceAnchor({ assetId, sessionToken: token, },);
    if (reportUnavailable(host, result, "Face anchor",)) { return true; }
    report(host, result, (data,) => `Face anchor (${data.source}): x=${data.x.toFixed(3,)} y=${data.y.toFixed(3,)}`,);
    return true;
  }

  if (name === "matte") {
    const assetId = rest[0];
    if (!assetId) {
      host.showError("Usage: /matte <assetId> [status|enqueue]",);
      return true;
    }

    if (rest[1] === "enqueue") {
      report(
        host,
        await enqueueMatte({ assetId, sessionToken: token, },),
        (data,) => `Matte queued (${data.status}).`,
      );

      return true;
    }

    const result = await getMatteStatus({ assetId, sessionToken: token, },);
    if (reportUnavailable(host, result, "Matte",)) { return true; }
    report(host, result, (data,) => `Matte: ${data.status}${data.error ? ` — ${data.error}` : ""}`,);
    return true;
  }

  if (name === "review-queue") {
    const state = rest[0];
    report(
      host,
      await listReviewQueue({ state, sessionToken: token, },),
      (rows,) =>
        numberedRows(
          rows,
          "Review queue is empty.",
          (row,) => `${field(row, "assetId", "id",)} ${field(row, "state",)} ${field(row, "reason",)}`,
        ),
    );

    return true;
  }

  if (name === "gif") {
    const query = rest.join(" ",);
    if (!query) {
      host.showError("Usage: /gif <query>",);
      return true;
    }

    const result = await searchGifs({ q: query, sessionToken: token, },);
    if (reportUnavailable(host, result, "GIF search",)) { return true; }
    report(
      host,
      result,
      (rows,) =>
        numberedRows(
          rows,
          "No GIFs found.",
          (row,) => `${field(row, "title", "name", "id",)} ${field(row, "url", "preview",)}`,
        ),
    );

    return true;
  }

  if (name === "rag-docs") {
    const action = rest[0];
    if (action === "delete" || action === "reindex") {
      const n = rest[1];
      if (!n || !/^\d+$/.test(n,)) {
        host.showError(`Usage: /rag-docs ${action} <n>${action === "delete" ? " confirm" : ""}`,);
        return true;
      }

      if (action === "delete" && !hasConfirm(rest,)) {
        host.showError("Usage: /rag-docs delete <n> confirm",);
        return true;
      }

      const listed = await listRagDocuments({ chatId: host.chatId ?? undefined, sessionToken: token, },);
      if (!listed.ok) {
        host.showError(listed.error,);
        return true;
      }

      const doc = listed.data[parseIntOr(n, 0,) - 1];
      const id = doc ? field(doc, "id",) : "";
      if (!id) {
        host.showError(`No RAG document #${n} — run /rag-docs for the list.`,);
        return true;
      }

      if (action === "delete") {
        report(host, await deleteRagDocument({ id, sessionToken: token, },), () => `RAG document ${id} deleted.`,);
      } else {
        report(
          host,
          await reindexRagDocument({ id, sessionToken: token, },),
          () => `RAG document ${id} reindex queued.`,
        );
      }

      return true;
    }

    if (action === "config") {
      report(
        host,
        await listRagDocuments({ chatId: host.chatId ?? undefined, sessionToken: token, },),
        (rows,) => ragDocRows(rows,),
      );

      return true;
    }

    report(
      host,
      await listRagDocuments({ chatId: host.chatId ?? undefined, sessionToken: token, },),
      (rows,) => ragDocRows(rows,),
    );

    return true;
  }

  if (name === "templates") {
    report(
      host,
      await listTemplates(token,),
      (rows,) => numberedRows(rows, "No templates.", (row,) => `${field(row, "name", "id",)} ${field(row, "id",)}`,),
    );

    return true;
  }

  if (name === "personas") {
    report(
      host,
      await listPersonas(token,),
      (rows,) => numberedRows(rows, "No personas.", (row,) => `${field(row, "name", "id",)} ${field(row, "id",)}`,),
    );

    return true;
  }

  if (name === "analytics") {
    const result = await getAnalyticsOverview(token,);
    if (reportUnavailable(host, result, "Analytics",)) { return true; }
    report(host, result, (data,) => analyticsRows(data,),);
    return true;
  }

  if (name === "proactive") {
    if (!host.chatId) {
      host.showError("No active chat. Create or select a chat first.",);
      return true;
    }

    const chatId = host.chatId;
    if (rest[0] === "check") {
      const actorId = rest[1];
      if (!actorId) {
        host.showError("Usage: /proactive check <actorId>",);
        return true;
      }

      report(
        host,
        await checkProactive({ chatId, actorId, sessionToken: token, },),
        (data,) => `Proactive: shouldMessage=${String(data.shouldMessage ?? "?",)} — ${field(data, "reason",)}`,
      );

      return true;
    }

    // No arg / `status`: list this chat's configs.
    report(
      host,
      await listProactiveConfigs({ chatId, sessionToken: token, },),
      (rows,) =>
        numberedRows(
          rows,
          "No proactive configs for this chat.",
          (row,) => `${field(row, "actorId", "actor_id",)} enabled=${String(row.enabled ?? "?",)}`,
        ),
    );

    return true;
  }

  if (name === "chains") {
    if (rest[0] === "validate") {
      const raw = rest.slice(1,).join(" ",);
      if (!raw) {
        system(host, "Usage: /chains validate <graph JSON> — paste a builder graph to validate it.",);
        return true;
      }

      const parsed = safeJsonParse<unknown>(raw,);
      if (!parsed.ok) {
        host.showError("Invalid graph JSON.",);
        return true;
      }

      report(
        host,
        await validateBuilderGraph({ workflow: parsed.value, sessionToken: token, },),
        (data,) =>
          data.ok
            ? "Chain graph is valid."
            : `Chain graph issues:\n${data.issues.map((i,) => `- ${i.kind}: ${i.message}`).join("\n",)}`,
      );

      return true;
    }

    report(
      host,
      await listBuilderChains(token,),
      (rows,) =>
        numberedRows(rows, "No builder chains.", (row,) => `${field(row, "name", "id",)} ${field(row, "id",)}`,),
    );

    return true;
  }

  // blog
  report(
    host,
    await listBlogPosts(token,),
    (rows,) =>
      numberedRows(rows, "No blog posts.", (row,) => `${field(row, "title", "id",)} ${field(row, "status",)}`,),
  );

  return true;
}

/** @param rows - RAG document rows */
function ragDocRows(rows: ContentRow[],): string {
  return numberedRows(
    rows,
    "No RAG documents.",
    (row,) => `${field(row, "title", "sourceKey", "id",)} ${field(row, "status",)}`,
  );
}

/** Defensive top-level rendering of the `t.Any` analytics payload. @param data - overview payload */
function analyticsRows(data: unknown,): string {
  if (data === null || typeof data !== "object") { return "Analytics: no data."; }
  const lines: string[] = [];
  for (const [key, value,] of Object.entries(data,)) {
    if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") {
      lines.push(`${key}: ${value}`,);
    } else if (Array.isArray(value,)) {
      lines.push(`${key}: ${value.length} rows`,);
    }
  }

  return lines.length > 0 ? `Analytics:\n${lines.join("\n",)}` : "Analytics: no data.";
}
