// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

export type {
  OpenWebUiSnapshotResult,
  OpenWebUiSourceFeatures,
  OpenWebUiSourceManifest,
  ReadOpenWebUiSourceOptions,
  ReadOpenWebUiSourceResult,
  SnapshotOpenWebUiDbOptions,
} from "./types";

export {
  defaultRedactHomePath,
  DENIED_SECRET_COLUMNS,
  DENIED_SECRET_TABLES,
  isDeniedConfigKey,
  isDeniedSecretColumn,
  isDeniedSecretTable,
  omitDeniedColumns,
  OpenWebUiImportError,
  redactHomePath,
  redactManifestPaths,
  resolvePathWithinRoot,
  resolveSourceRoot,
} from "./redaction";

export type { OpenWebUiProbeTable, OpenWebUiSchemaInfo, } from "./source-reader";
export {
  collectOpenWebUiCounts,
  countOpenWebUiSkippedSecrets,
  detectOpenWebUiSchema,
  inspectSourceDbFiles,
  openReadOnlySqlite,
  OPENWEBUI_PROBE_TABLES,
  readOpenWebUiSource,
  snapshotOpenWebUiDb,
} from "./source-reader";

export type {
  ExtractOpenWebUiChatsOptions,
  OpenWebUiChatExtraction,
  ReadOpenWebUiChatsResult,
} from "./chat-extractor";
export {
  extractOpenWebUiChats,
  extractOpenWebUiChatsFromSnapshot,
  readOpenWebUiChats,
} from "./chat-extractor";

export type {
  OpenWebUiAttachmentRelinkResult,
  RelinkOpenWebUiAttachmentsParams,
} from "./attachment-extractor";
export {
  decodeDataImageUrl,
  relinkOpenWebUiAttachments,
} from "./attachment-extractor";

export type {
  ExtractOpenWebUiFoldersAndTagsOptions,
  OpenWebUiChatFolderProvenance,
  OpenWebUiChatTagLink,
  OpenWebUiFolderInertData,
  OpenWebUiFolderTagExtraction,
  OpenWebUiImportedFolder,
  OpenWebUiImportedTag,
  ReadOpenWebUiFoldersAndTagsResult,
} from "./folder-tag-extractor";
export {
  extractOpenWebUiFoldersAndTags,
  extractOpenWebUiFoldersAndTagsFromDb,
  extractOpenWebUiFoldersAndTagsFromSnapshot,
  readOpenWebUiFoldersAndTags,
} from "./folder-tag-extractor";

export type {
  ExtractOpenWebUiPresetPersonaOptions,
  OpenWebUiAllowlistedSamplingParams,
  OpenWebUiModelIdKind,
  OpenWebUiModelIdRef,
  OpenWebUiModelPresetImport,
  OpenWebUiModelPresetProvenance,
  OpenWebUiPersonaAvatar,
  OpenWebUiPersonaMappingCandidate,
  OpenWebUiPresetPersonaExtraction,
  OpenWebUiPromptTemplateImport,
  OpenWebUiPromptTemplateProvenance,
  ReadOpenWebUiPresetPersonaResult,
} from "./preset-persona-extractor";
export {
  extractOpenWebUiModelPresets,
  extractOpenWebUiPersonaMappingCandidate,
  extractOpenWebUiPresetPersonaData,
  extractOpenWebUiPromptTemplates,
  readOpenWebUiPresetPersonaData,
  sanitizeModelIdRef,
} from "./preset-persona-extractor";

export type {
  ExtractOpenWebUiMemoriesNotesOptions,
  OpenWebUiImportedMemory,
  OpenWebUiImportedNote,
  OpenWebUiMemoryNoteExtraction,
  ReadOpenWebUiMemoriesNotesResult,
} from "./memory-note-extractor";
export {
  extractNoteContentText,
  extractOpenWebUiMemoriesNotes,
  extractOpenWebUiMemoriesNotesFromDb,
  extractOpenWebUiMemoriesNotesFromSnapshot,
  MEMORY_NOTE_OPT_IN_WARNING,
  MEMORY_NOTE_SENSITIVE_WARNING,
  readOpenWebUiMemoriesNotes,
  renderOpenWebUiMemoryNoteMarkdown,
} from "./memory-note-extractor";

export type {
  ExtractOpenWebUiKnowledgeRagOptions,
  OpenWebUiKnowledgeRagExtraction,
  OpenWebUiKnowledgeSourceKind,
  OpenWebUiKnowledgeSourceRecord as OpenWebUiKnowledgeRagSourceRecord,
  OpenWebUiVectorCollectionAction,
  OpenWebUiVectorCollectionClass,
  OpenWebUiVectorCollectionInventoryItem as OpenWebUiKnowledgeRagVectorCollectionItem,
  ReadOpenWebUiKnowledgeRagResult,
} from "./knowledge-rag-extractor";
export {
  extractOpenWebUiKnowledgeRagFromDb,
  extractOpenWebUiKnowledgeRagFromSnapshot,
  KNOWLEDGE_NO_EMBEDDING_RUN_WARNING,
  KNOWLEDGE_RAG_REBUILD_WARNING,
  KNOWLEDGE_USER_MEMORY_SIGNAL_WARNING,
  KNOWLEDGE_WEB_SEARCH_CACHE_WARNING,
  readOpenWebUiKnowledgeRag,
} from "./knowledge-rag-extractor";

export type {
  ExtractOpenWebUiKnowledgeReembedOptions,
  OpenWebUiKnowledgeIngestFn,
  OpenWebUiKnowledgeIngestResult,
  OpenWebUiKnowledgeRecordStatus,
  OpenWebUiKnowledgeReembedPlan,
  OpenWebUiKnowledgeSourceRecord as OpenWebUiKnowledgeReembedSourceRecord,
  OpenWebUiVectorCollectionDisposition,
  OpenWebUiVectorCollectionInventoryItem as OpenWebUiKnowledgeReembedVectorCollectionItem,
  OpenWebUiVectorCollectionKind,
  OpenWebUiVectorDbInventory,
  ReadOpenWebUiKnowledgeReembedResult,
} from "./knowledge-reembed";
export {
  classifyOpenWebUiVectorCollection,
  importOpenWebUiKnowledgeWithExplicitReembed,
  inventoryOpenWebUiVectorDb,
  KNOWLEDGE_REEMBED_NO_PIPELINE_WARNING,
  KNOWLEDGE_REEMBED_OPT_IN_WARNING,
  KNOWLEDGE_REEMBED_SENSITIVE_WARNING,
  KNOWLEDGE_VECTOR_NOT_IMPORTED_WARNING,
  planOpenWebUiKnowledgeReembedFromDb,
  reembedOpenWebUiKnowledge,
  reembedOpenWebUiKnowledgeFromDb,
  reembedOpenWebUiKnowledgeFromSnapshot,
} from "./knowledge-reembed";

export type {
  ExtractOpenWebUiToolFunctionInventoryOptions,
  OpenWebUiConfigKeyInventoryItem,
  OpenWebUiToolFunctionInventory,
  OpenWebUiToolFunctionInventoryItem,
  ReadOpenWebUiToolFunctionInventoryResult,
} from "./tool-function-inventory";
export {
  extractOpenWebUiToolFunctionInventoryFromDb,
  extractOpenWebUiToolFunctionInventoryFromSnapshot,
  readOpenWebUiToolFunctionInventory,
  TOOL_FUNCTION_INVENTORY_WARNING,
} from "./tool-function-inventory";

export type {
  OpenWebUiRestoreTargetDetection,
} from "./restore-guard";
export {
  assertNotOpenWebUiRestoreTarget,
  detectOpenWebUiRestoreTarget,
  OPENWEBUI_RESTORE_REFUSAL_MESSAGE,
} from "./restore-guard";

export type {
  OpenWebUiImportCommitSummary,
  OpenWebUiImportCommitTarget,
  OpenWebUiImportMode,
  OpenWebUiImportPlan,
  OpenWebUiImportStep,
  OpenWebUiImportStepStatus,
  RunOpenWebUiImportOptions,
} from "./runner";
export { runOpenWebUiImport, } from "./runner";
