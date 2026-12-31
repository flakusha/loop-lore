// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** External transcript types (normalized, redacted, untrusted data). */
import type { HarnessTurnTranscript, } from "../turn-transcript";

export type ExternalTranscriptSourceKind =
  | "omp"
  | "opencode"
  | "agy"
  | "aider"
  | "cline"
  | "openclaw"
  | "claude_code"
  | "codex"
  | "gemini_cli"
  | "goose"
  | "cursor"
  | "kiro"
  | "hermes"
  | "amp"
  | "generic_jsonl"
  | "generic_text";

export type ExternalTranscriptFormat = "jsonl" | "sqlite" | "markdown" | "json" | "protobuf-sqlite" | "unknown";

/** One normalized turn. Extends the harness turn shape with provenance fields. */
export interface NormalizedExternalTurn extends HarnessTurnTranscript {
  sourceEventId?: string;
  parentEventId?: string;
  timestamp?: string;
  model?: string;
  usage?: Record<string, unknown>;
  rawType?: string;
}

/** Provenance envelope for one imported/previewed external session. */
export interface ExternalSessionRef {
  kind: ExternalTranscriptSourceKind;
  locator: string;
  locatorHash: string;
  sessionId?: string;
  /** Display label (e.g. named child file stem), redacted. */
  label?: string;
  /** Parent session locator/id when the source records fork lineage, redacted. */
  parentSession?: string;
  /** Resolved parent session id when the source provides a path/id lineage value. */
  parentSessionId?: string;
  /** Fork trigger kind (e.g. task) when the source records it. */
  forkTrigger?: string;
  workspacePath?: string;
  startedAt?: string;
  updatedAt?: string;
  sizeBytes?: number;
  mtimeMs?: number;
  format: ExternalTranscriptFormat;
}

/** Why a non-chat file/dir was skipped instead of listed as a session. */
export type ExternalTranscriptSkipKind =
  | "changes_journal"
  | "advisor_sidecar"
  | "blobs_directory"
  | "log_file"
  | "markdown_summary"
  | "malformed_jsonl"
  | "non_session_jsonl"
  | "symlink"
  | "other_file"
  | "denied_or_oversized";

/** One aggregated sidecar/skip classification row. */
export interface ExternalTranscriptSkipClass {
  kind: ExternalTranscriptSkipKind;
  reason: string;
  count: number;
}

/** Session listing plus explicit sidecar/skip counts. */
export interface ExternalSessionListReport {
  sessions: ExternalSessionRef[];
  sidecars: ExternalTranscriptSkipClass[];
  sidecarCount: number;
  scanned: number;
  truncated: boolean;
}

/** Bounded search parameters across configured sources and/or imported rows. */
export interface TranscriptSearchParams {
  source?: ExternalTranscriptSourceKind;
  sessionId?: string;
  query: string;
  limit?: number;
  caseSensitive?: boolean;
  maxSessions?: number;
}

/** One bounded, redacted search excerpt hit. */
export interface TranscriptSearchHit {
  source: ExternalTranscriptSourceKind;
  scope: "sources" | "imported";
  locatorHash: string;
  sessionId?: string;
  label?: string;
  parentSession?: string;
  forkTrigger?: string;
  turnIndex: number;
  role?: string;
  timestamp?: string;
  field: "text" | "thinking" | "toolCall" | "toolResult";
  excerpt: string;
}

/** Bounded search response with capped totals. */
export interface TranscriptSearchResult {
  scope: "sources" | "imported" | "all";
  results: TranscriptSearchHit[];
  total: number;
  limit: number;
  truncated: boolean;
  capped: boolean;
  scannedSessions: number;
  scannedTurns: number;
}

/** Imported normalized row projection for bounded store search. */
export interface ImportedTranscriptRow {
  source_kind: string;
  source_locator_hash: string;
  source_session_id?: string | null;
  normalized_json: string;
}

/** Export output format. */
export type TranscriptExportFormat = "jsonl" | "markdown";

/** Export selection + bounded output parameters. */
export interface TranscriptExportParams {
  source: ExternalTranscriptSourceKind;
  locator?: string;
  sessionId?: string;
  format?: TranscriptExportFormat;
  includeChildren?: boolean;
  maxBytes?: number;
}

/** Per-session lineage/provenance metadata included in exports. */
export interface ExportedSessionMeta {
  source: ExternalTranscriptSourceKind;
  locatorHash: string;
  sessionId?: string;
  label?: string;
  parentSession?: string;
  parentSessionId?: string;
  forkTrigger?: string;
  workspacePath?: string;
  startedAt?: string;
  updatedAt?: string;
  sizeBytes?: number;
  mtimeMs?: number;
  format: ExternalTranscriptFormat;
  turnCount: number;
}

/** Top-level export lineage summary. */
export interface ExportLineage {
  rootSessionId?: string;
  parentSession?: string;
  forkTrigger?: string;
  children: Array<{ sessionId?: string; label?: string; forkTrigger?: string }>;
}

/** Bounded normalized export payload returned by route / written by CLI. */
export interface TranscriptExportResult {
  format: TranscriptExportFormat;
  mediaType: string;
  content: string;
  bytes: number;
  truncated: boolean;
  warnings: string[];
  redaction: { mode: "strict"; secretsRedacted: true };
  lineage: ExportLineage;
  sessions: ExportedSessionMeta[];
}

/** Normalized external transcript payload (redacted). */
export interface NormalizedExternalTranscript {
  source: Omit<ExternalSessionRef, "locator"> & { locator: string };
  turns: NormalizedExternalTurn[];
  warnings: string[];
  redaction: { mode: "strict"; secretsRedacted: true };
}

/** Bounded parse/list options. */
export interface ExternalTranscriptLimits {
  maxBytes: number;
  maxTurns: number;
  maxLineBytes?: number;
  maxJsonDepth?: number;
}

/** Adapter contract: list and parse external sessions (no shell, read-only). */
export interface ExternalTranscriptAdapter {
  kind: ExternalTranscriptSourceKind;
  detect(root: string,): Promise<boolean>;
  listSessions(root: string, opts: ExternalTranscriptLimits & { limit?: number; cursor?: string },): Promise<
    ExternalSessionRef[]
  >;
  /** Optional richer listing that also reports skipped sidecar counts. */
  listSessionsDetailed?(
    root: string,
    opts: ExternalTranscriptLimits & { limit?: number; cursor?: string },
  ): Promise<ExternalSessionListReport>;
  parseSession(
    ref: ExternalSessionRef,
    root: string,
    opts: ExternalTranscriptLimits,
  ): Promise<NormalizedExternalTranscript>;
}
