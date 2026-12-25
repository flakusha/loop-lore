// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 275

/**
 * Ordered OpenWebUI import runner: safe extractors first, read-only dry-run
 * plan by default, explicit commit for loop-lore writes. No network access
 * and no automatic ingestion; memories/notes and knowledge re-embed are opt-in.
 */
import type { Database, } from "bun:sqlite";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { importChat, } from "../../routes/chats/import-service";
import { relinkOpenWebUiAttachments, } from "./attachment-relink";
import { extractOpenWebUiChats, } from "./chat-extractor";
import { extractOpenWebUiFoldersAndTagsFromDb, } from "./folder-tag-extractor";
import { extractOpenWebUiKnowledgeRagFromDb, } from "./knowledge-rag-extractor";
import {
  KNOWLEDGE_REEMBED_OPT_IN_WARNING,
  planOpenWebUiKnowledgeReembedFromDb,
} from "./knowledge-reembed";
import {
  extractOpenWebUiMemoriesNotesFromDb,
  MEMORY_NOTE_OPT_IN_WARNING,
} from "./memory-note-extractor";
import { extractOpenWebUiPresetPersonaData, } from "./preset-persona-extractor";
import {
  defaultRedactHomePath,
  DENIED_SECRET_COLUMNS,
  DENIED_SECRET_TABLES,
  OpenWebUiImportError,
  redactManifestPaths,
} from "./redaction";
import { openReadOnlySqlite, readOpenWebUiSource, } from "./source-reader";
import { extractOpenWebUiToolFunctionInventoryFromDb, } from "./tool-function-inventory";
import type { OpenWebUiSourceManifest, } from "./types";

export type OpenWebUiImportMode = "dry-run" | "commit";
export type OpenWebUiImportStepStatus = "completed" | "planned" | "skipped" | "committed";

export interface OpenWebUiImportCommitTarget {
  database: Kysely<DB>;
  config: Config;
  userId: string;
  uploadDir: string;
}

export interface OpenWebUiImportCommitSummary {
  chatsImported: number;
  messagesImported: number;
  attachmentAssets: number;
  attachmentLinks: number;
  skippedAttachments: number;
  warnings: string[];
}

export interface OpenWebUiImportStep {
  id: string;
  status: OpenWebUiImportStepStatus;
  counts: Record<string, number>;
  warnings: string[];
}

export interface OpenWebUiImportPlan {
  kind: "openwebui-import-plan";
  mode: OpenWebUiImportMode;
  source: { manifest: OpenWebUiSourceManifest };
  steps: OpenWebUiImportStep[];
  warnings: string[];
  skippedSecrets: number;
  commit: OpenWebUiImportCommitSummary | null;
}

export interface RunOpenWebUiImportOptions {
  sourceRoot: string;
  mode?: OpenWebUiImportMode;
  includeMemories?: boolean;
  includeNotes?: boolean;
  knowledgeReembed?: boolean;
  redactHomePath?: string | null;
  tmpDir?: string;
  commit?: OpenWebUiImportCommitTarget;
}

/**
 * @param db - read-only snapshot database
 * @returns source chat ids in deterministic order
 */
function listSourceChatIds(db: Database,): string[] {
  const table = db.query<{ name: string }, []>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'chat'",
  ).get();

  if (!table) { return []; }
  const rows = db.query<{ id: string | null }, []>("SELECT id FROM chat ORDER BY id",).all();
  return rows.flatMap((row,) => typeof row.id === "string" && row.id.trim() !== "" ? [row.id,] : []);
}

/**
 * Run the OpenWebUI import pipeline in deterministic order.
 * @param opts - source, flags, redaction, and optional explicit commit target
 * @throws {OpenWebUiImportError} When the source is invalid or commit lacks target/writes fail
 * @returns redacted plan manifest; commit summary when mode is `commit`
 */
export async function runOpenWebUiImport(
  opts: RunOpenWebUiImportOptions,
): Promise<OpenWebUiImportPlan> {
  const mode = opts.mode ?? "dry-run";
  const target = mode === "commit" ? opts.commit : undefined;
  if (mode === "commit" && !target) {
    throw new OpenWebUiImportError("Commit mode requires a target database, config, user and upload dir",);
  }

  const homePath = opts.redactHomePath === undefined ? defaultRedactHomePath() : opts.redactHomePath;
  const source = readOpenWebUiSource(opts.sourceRoot, {
    redactHomePath: homePath,
    tmpDir: opts.tmpDir,
  },);

  let db: Database | undefined;

  try {
    db = openReadOnlySqlite(source.snapshotPath,);
    const includeMemories = opts.includeMemories === true;
    const includeNotes = opts.includeNotes === true;
    const knowledgeReembed = opts.knowledgeReembed === true;

    const chatExtraction = extractOpenWebUiChats(db,);
    const folderTags = extractOpenWebUiFoldersAndTagsFromDb(db,);
    const presets = extractOpenWebUiPresetPersonaData(db, { homePath, },);
    const memoryNotes = includeMemories || includeNotes
      ? extractOpenWebUiMemoriesNotesFromDb(db, { includeMemories, includeNotes, homePath, },)
      : null;

    const tools = extractOpenWebUiToolFunctionInventoryFromDb(db, { homePath, },);
    const knowledgeRag = extractOpenWebUiKnowledgeRagFromDb(db, {
      sourceRoot: source.sourceRoot,
      homePath,
    },);

    const reembedPlan = knowledgeReembed
      ? planOpenWebUiKnowledgeReembedFromDb(db, source.sourceRoot, { optIn: true, homePath, },)
      : null;

    const chatWarnings = [...chatExtraction.warnings,];
    const attachmentWarnings: string[] = [];
    let commitSummary: OpenWebUiImportCommitSummary | null = null;

    if (target) {
      let chatsImported = 0;
      let messagesImported = 0;
      let attachmentAssets = 0;
      let attachmentLinks = 0;
      let skippedAttachments = 0;

      for (const sourceChatId of listSourceChatIds(db,)) {
        const extracted = extractOpenWebUiChats(db, { chatIds: [sourceChatId,], },);
        const imported = extracted.chats[0];
        if (!imported) {
          chatWarnings.push(...extracted.warnings,);
          continue;
        }

        const result = await importChat({
          database: target.database,
          config: target.config,
          userId: target.userId,
          imported,
        },);

        chatsImported += 1;
        messagesImported += result.imported;
        chatWarnings.push(...result.warnings,);

        const relinked = await relinkOpenWebUiAttachments({
          database: target.database,
          config: target.config,
          uploadDir: target.uploadDir,
          userId: target.userId,
          chatId: result.chatId,
          sourceRoot: source.sourceRoot,
          snapshotPath: source.snapshotPath,
          sourceChatId,
          messageIdBySourceId: result.sourceMessageIdToMessageId,
        },);

        attachmentAssets += relinked.importedAssets;
        attachmentLinks += relinked.linkedAttachments;
        skippedAttachments += relinked.skipped;
        attachmentWarnings.push(...relinked.warnings,);
      }

      commitSummary = {
        chatsImported,
        messagesImported,
        attachmentAssets,
        attachmentLinks,
        skippedAttachments,
        warnings: [...new Set([...chatWarnings, ...attachmentWarnings,],),],
      };
    }

    const totalMessages = chatExtraction.chats.reduce((sum, chat,) => sum + chat.messages.length, 0,);
    const steps: OpenWebUiImportStep[] = [
      {
        id: "S0-source",
        status: "completed",
        counts: { ...source.manifest.counts, },
        warnings: [...source.manifest.warnings,],
      },
      {
        id: "S9-secrets",
        status: "completed",
        counts: {
          skippedSecrets: source.manifest.skippedSecrets,
          deniedSecretTables: DENIED_SECRET_TABLES.size,
          deniedSecretColumns: Object.values(DENIED_SECRET_COLUMNS,)
            .reduce((sum, columns,) => sum + columns.length, 0,),
        },
        warnings: [],
      },
      {
        id: "S2-chats",
        status: target ? "committed" : "planned",
        counts: { chats: chatExtraction.chats.length, messages: totalMessages, },
        warnings: [...new Set(chatWarnings,),],
      },
      {
        id: "S3-attachments",
        status: target ? "committed" : "planned",
        counts: target
          ? {
            importedAssets: commitSummary?.attachmentAssets ?? 0,
            linkedAttachments: commitSummary?.attachmentLinks ?? 0,
            skipped: commitSummary?.skippedAttachments ?? 0,
          }
          : {
            file: source.manifest.counts.file ?? 0,
            chat_file: source.manifest.counts.chat_file ?? 0,
          },
        warnings: [...new Set(attachmentWarnings,),],
      },
      {
        id: "S4-folders-tags",
        status: "planned",
        counts: {
          folders: folderTags.folders.length,
          tags: folderTags.tags.length,
          chatTagLinks: folderTags.chatTagLinks.length,
          chatProvenance: folderTags.chatProvenance.length,
        },
        warnings: [...folderTags.warnings,],
      },
      {
        id: "S5-presets",
        status: "planned",
        counts: {
          modelPresets: presets.modelPresets.length,
          promptTemplates: presets.promptTemplates.length,
          personaCandidates: presets.personaCandidate ? 1 : 0,
        },
        warnings: [...presets.warnings,],
      },
      {
        id: "S6-memories-notes",
        status: memoryNotes ? "planned" : "skipped",
        counts: {
          memories: memoryNotes?.memories.length ?? 0,
          notes: memoryNotes?.notes.length ?? 0,
        },
        warnings: memoryNotes ? [...memoryNotes.warnings,] : [MEMORY_NOTE_OPT_IN_WARNING,],
      },
      {
        id: "S8-tools",
        status: "completed",
        counts: {
          items: tools.items.length,
          configKeys: tools.configKeys.length,
          ...tools.counts,
        },
        warnings: [...tools.warnings,],
      },
      {
        id: "S7-knowledge",
        status: reembedPlan ? "planned" : "skipped",
        counts: reembedPlan
          ? { ...knowledgeRag.counts, ...reembedPlan.counts, }
          : {
            knowledge: knowledgeRag.knowledge.length,
            documents: knowledgeRag.documents.length,
            vectorCollections: knowledgeRag.vectorCollections.length,
          },
        warnings: reembedPlan
          ? [...knowledgeRag.warnings, ...reembedPlan.warnings,]
          : [...knowledgeRag.warnings, KNOWLEDGE_REEMBED_OPT_IN_WARNING,],
      },
    ];

    const warnings = [...new Set(steps.flatMap((step,) => step.warnings),),];
    const plan: OpenWebUiImportPlan = {
      kind: "openwebui-import-plan",
      mode,
      source: { manifest: source.manifest, },
      steps,
      warnings,
      skippedSecrets: source.manifest.skippedSecrets,
      commit: commitSummary,
    };

    return redactManifestPaths(plan, homePath,);
  } finally {
    db?.close();
    source.cleanup();
  }
}
