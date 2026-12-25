// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Feature flags detected from OpenWebUI schema/data shape (not version string). */
export interface OpenWebUiSourceFeatures {
  normalized_chat_message: boolean;
  chat_blob_history: boolean;
}

/** Read-only manifest describing an OpenWebUI source snapshot. */
export interface OpenWebUiSourceManifest {
  sourceRoot: string;
  dbSnapshotPath: string;
  alembicVersion: string | null;
  tablesPresent: string[];
  counts: Record<string, number>;
  warnings: string[];
  features: OpenWebUiSourceFeatures;
  /** Count of secret-bearing items detected and skipped at the read boundary
   * (denied-secret table rows + denied config keys). Never includes secret values. */
  skippedSecrets: number;
}

/** Result of creating a WAL-safe snapshot of the OpenWebUI DB. */
export interface OpenWebUiSnapshotResult {
  sourceRoot: string;
  sourceDbPath: string;
  snapshotPath: string;
  warnings: string[];
  /** Removes the temp snapshot dir/file. Safe to call multiple times. */
  cleanup: () => void;
}

export interface ReadOpenWebUiSourceOptions {
  /**
   * Absolute home path to redact from manifest/warning path segments.
   * Default: `process.env.HOME`. Pass `null` to disable redaction.
   */
  redactHomePath?: string | null;
  /** Parent directory for the temp snapshot. Default: `os.tmpdir()`. */
  tmpDir?: string;
}

/** Result of reading an OpenWebUI source. Manifest paths may be redacted; use
 * `sourceRoot`/`snapshotPath` for actual file operations. */
export interface ReadOpenWebUiSourceResult {
  manifest: OpenWebUiSourceManifest;
  /** Real (unredacted) source root path for downstream reads. */
  sourceRoot: string;
  /** Real (unredacted) snapshot DB path for downstream reads. */
  snapshotPath: string;
  cleanup: () => void;
}

export interface SnapshotOpenWebUiDbOptions {
  /** Parent directory for the temp snapshot. Default: `os.tmpdir()`. */
  tmpDir?: string;
}
