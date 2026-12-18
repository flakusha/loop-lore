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
