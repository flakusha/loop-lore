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
  workspacePath?: string;
  startedAt?: string;
  updatedAt?: string;
  sizeBytes?: number;
  mtimeMs?: number;
  format: ExternalTranscriptFormat;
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
  parseSession(
    ref: ExternalSessionRef,
    root: string,
    opts: ExternalTranscriptLimits,
  ): Promise<NormalizedExternalTranscript>;
}
