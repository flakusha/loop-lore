// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shapes and post-response side effects shared by the two generation
 * delivery paths. Each caller keeps its own transport, telemetry payload,
 * persistence fields and abort/error path — only byte-identical logic lives
 * here. Pure extraction; no wire behaviour changes.
 */

import type { Kysely, } from "kysely";
import type { CompressionMetadata, } from "../../assistant/prompt/types";
import { authorCarriageIfEnabled, } from "../../chat/service/carriage-authoring";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import type { ResourceManager, } from "../../llm";
import { extractAndStoreMemories, } from "../../memory";
import type { GenerateRequest as ProviderRequest, LLMProvider, } from "../providers/types";
import type { PersistedLayerTrace, } from "../quality";
import type { GenerationMessage, } from "../types";
import type { GenerateRequest, } from "./types";

/** Minimal error-logging surface required by the shared failure handlers. */
export interface ErrorLogger {
  error(message: string, error?: Error,): void;
}

/** Options shared by the non-streaming (JSON) and streaming (SSE) paths. */
export interface GenerateRouteOpts {
  input: GenerateRequest;
  database: Kysely<DB>;
  messages: GenerationMessage[];
  cfg: Config;
  userId?: string;
  attemptId: string;
  modelId: string;
  providerName: string;
  providerReq: ProviderRequest;
  failoverList: { name: string; provider: LLMProvider }[];
  /** Compression metadata from prompt assembly; zeroed when omitted (tests). */
  compression?: CompressionMetadata;
  /** Bounded per-assembly layer trace stamped on the stored message. */
  layerTrace?: PersistedLayerTrace;
  /** Scheduler override (tests); production uses the process-wide manager. */
  scheduler?: ResourceManager;
}

/** Zero compression baseline when the caller omits metadata (tests). */
export const NO_COMPRESSION: CompressionMetadata = {
  droppedTokens: 0,
  droppedSections: [],
  compacted: false,
  compactedTokens: 0,
};

/** Build the rejection handler for a best-effort void side effect. */
export function backgroundFailureLogger(log: ErrorLogger, label: string,): (error: unknown,) => void {
  return (error: unknown,) => {
    log.error(label, error instanceof Error ? error : undefined,);
  };
}

/** Inputs for the post-delivery memory and carriage side effects. */
export interface PostDeliverySideEffectsOpts {
  database: Kysely<DB>;
  input: GenerateRequest;
  messageId: string;
  cfg: Config;
  userId?: string;
  aiContent: string;
  log: ErrorLogger;
}

/**
 * Best-effort memory extraction and hidden carriage authoring after a
 * delivered response. Callers decide WHETHER to invoke it; this owns only
 * the identical side effects and their error logging.
 */
export function runPostDeliverySideEffects({
  database,
  input,
  messageId,
  cfg,
  userId,
  aiContent,
  log,
}: PostDeliverySideEffectsOpts,): void {
  const { actorId, chatId, } = input;
  void extractAndStoreMemories(database, {
    actorId,
    chatId,
    messageId,
    sourceMessageIds: [messageId,],
    extractionKind: "single_response",
    aiContent,
    config: cfg,
    userId,
  },).catch(backgroundFailureLogger(log, "Memory extraction failed",),);

  void authorCarriageIfEnabled(database, {
    chatId,
    aiContent,
    config: cfg,
    userId,
  },).catch(backgroundFailureLogger(log, "Carriage authoring failed",),);
}
