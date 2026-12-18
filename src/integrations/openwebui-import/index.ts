// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

export type {
  OpenWebUiSourceFeatures,
  OpenWebUiSourceManifest,
  OpenWebUiSnapshotResult,
  ReadOpenWebUiSourceOptions,
  ReadOpenWebUiSourceResult,
  SnapshotOpenWebUiDbOptions,
} from "./types";

export {
  DENIED_SECRET_COLUMNS,
  DENIED_SECRET_TABLES,
  OpenWebUiImportError,
  defaultRedactHomePath,
  isDeniedConfigKey,
  isDeniedSecretColumn,
  isDeniedSecretTable,
  omitDeniedColumns,
  redactHomePath,
  redactManifestPaths,
  resolvePathWithinRoot,
  resolveSourceRoot,
} from "./redaction";

export type { OpenWebUiProbeTable, OpenWebUiSchemaInfo } from "./source-reader";
export {
  OPENWEBUI_PROBE_TABLES,
  collectOpenWebUiCounts,
  detectOpenWebUiSchema,
  inspectSourceDbFiles,
  openReadOnlySqlite,
  readOpenWebUiSource,
  snapshotOpenWebUiDb,
} from "./source-reader";
