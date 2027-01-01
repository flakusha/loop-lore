// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Provider interface + shared types for LLM generation.
//
// Every LLM provider implements LLMProvider. Register via registry.
// See .plan/epics/epic-provider-plugin-ecosystem.md for architecture.

import type { PricingPer1M, } from "../../../packages/core/src/config/schema";
import type { AuxTaskName, } from "../../aux-pipeline/types";
import type { GenerationMessage, } from "../gen-types-options";
import type { TokenUsage, } from "../gen-types-results";
import type { HarnessCallContext, } from "./harness-context";

// ── Capabilities ──────────────────────────────────────────

/** */
export interface ProviderCapabilities {
  /** Provider type identifier used in config + DB */
  type:
    | "openai-compatible"
    | "anthropic"
    | "ollama"
    | "sd-cpp"
    | "bedrock"
    | "deepl"
    | "libretranslate"
    | "google-translate";
  /** Human-readable label */
  label: string;
  /** Text generation supported */
  text: boolean;
  /** Image generation supported */
  image: boolean;
  /** Embeddings supported (memory system) */
  embeddings: boolean;
  /** Streaming supported */
  streaming: boolean;
  /** Tool/function calling supported */
  tools: boolean;
  /** Thinking/reasoning content supported */
  thinking: boolean;
  /** USD per 1k tokens. Absent = unknown; the router ranks unknown last. */
  costPer1kTokens?: number;
  /** Instance-level $/1M components; absent = unknown. The router derives the legacy scalar from these when costPer1kTokens is absent. */
  pricingPer1M?: PricingPer1M;
  /** Mean latency in ms. Absent = unknown; the router ranks unknown last. */
  avgLatencyMs?: number;
  /** Total context window in tokens. Absent = unknown. */
  contextWindow?: number;
  /** Max tokens the model can emit. Absent = unknown. */
  maxOutputTokens?: number;
}

/**
 * One ordered failover candidate: a registered provider instance plus,
 * for per-model candidates (buildFailoverList expansion), the concrete
 * model this attempt must dispatch. Absent `model` = dispatch the
 * request model verbatim (the instance-default entry; aux role
 * candidates and pinned lists rely on this).
 */
export interface FailoverEntry {
  /** Provider instance name (registry key). */
  name: string;
  provider: LLMProvider;
  /** Concrete model for this attempt; absent = request model. */
  model?: string;
}

// ── Request / Response ────────────────────────────────────

/** */
export interface ToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

/** */
export interface ToolDef {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}
// Re-exported so `from "./types"` keeps resolving it; the definition lives in
// its own module (see ./harness-context for why).
export type { HarnessCallContext, } from "./harness-context";

/** */
export interface GenerateRequest {
  /** Model ID/alias to use */
  model: string;
  /** Chat-style messages */
  messages: GenerationMessage[];
  /** Per-request API key override (BYO key support) */
  apiKey?: string;
  /** Per-attempt BYO key lookup; absent = `apiKey` is shared by every attempt */
  resolveApiKey?: UserApiKeyResolver;
  /**
   * Owner of a BYO apiKey, for shared-ledger pool attribution: with a
   * resolved per-attempt apiKey present, usage debits this user pool
   * instead of the instance pool. Set by the BYO seams (resolveProvider
   * callers, aux runner); absent = instance pool.
   */
  ledgerUserId?: string;
  /** Tool definitions for function calling */
  tools?: ToolDef[];
  /** Generation parameters */
  params: {
    temperature?: number;
    maxTokens?: number;
    topP?: number;
    stream?: boolean;
    stop?: string[];
    presencePenalty?: number;
    frequencyPenalty?: number;
    /** llama.cpp extended params (passthrough) */
    minP?: number;
    topK?: number;
    typicalP?: number;
    repeatPenalty?: number;
    dryMultiplier?: number;
    dryBase?: number;
    dryAllowedLength?: number;
    xtcProbability?: number;
    dynatempRange?: number;
    dynatempExponent?: number;
    reasoningBudget?: number;
    /** llama.cpp thinking-level knob (per-request `reasoning_effort`) */
    reasoningEffort?: string;
    /** llama-server chat-template kwargs passthrough (`chat_template_kwargs`) */
    chatTemplateKwargs?: Record<string, unknown>;
    /** llama-server thinking-tag extraction (`reasoning_format`, e.g. `deepseek`) */
    reasoningFormat?: string;
    /** Reuse cached prompt prefix (llama-server `cache_prompt`) */
    cachePrompt?: boolean;
    /** GBNF grammar for constrained generation (llama-server `grammar`) */
    grammar?: string;
    /** Structured-output schema (llama-server `response_format`) */
    responseFormat?: Record<string, unknown>;
    [key: string]: unknown; // provider-specific overrides
  };
  /** Abort signal for cancellation */
  signal?: AbortSignal;
  /**
   * AUX pipeline task id, threaded explicitly past the provider boundary so
   * mock/e2e providers can route scripted replies without sniffing prompt
   * text (`detectAuxTask` is the fallback). Local metadata only — never
   * serialized to a provider (bodies are built from explicit fields).
   * Undefined for non-aux dispatch sites.
   */
  auxTask?: AuxTaskName;
  /**
   * Harness exec-log context. Local metadata only — never serialized to a
   * provider. Carried here because both generate-route paths spread
   * `providerReq` into the egress call, so one field reaches every dispatch
   * site without threading a parameter through the route internals.
   */
  harness?: HarnessCallContext;
}

/** */
export interface GenerateResponse {
  content: string;
  thinking?: string;
  toolCalls?: ToolCall[];
  finishReason: "stop" | "length" | "error" | "cancelled";
  usage: TokenUsage;
}

/** */
export interface ChunkEvent {
  type: "content" | "thinking" | "tool_call" | "done" | "error";
  content?: string;
  toolCall?: ToolCall;
  finishReason?: string;
  usage?: TokenUsage;
}

/** Stream handler called per chunk */
export type StreamHandler = (chunk: ChunkEvent,) => void;

/**
 * Resolves the BYO API key for one named provider. Returning undefined means
 * "no user key for this provider" — the provider then falls back to its own
 * configured server key.
 */
export type UserApiKeyResolver = (providerName: string,) => Promise<string | undefined>;

// ── Error types ───────────────────────────────────────────

/** */
export class ProviderError extends Error {
  readonly statusCode?: number;
  readonly retryable: boolean;
  readonly retryAfter?: number;

  /**
   * @param message
   * @param options
   * @param statusCode
   * @param retryable
   * @param retryAfter
   */
  constructor(
    message: string,
    options?: ErrorOptions,
    statusCode?: number,
    retryable = false,
    retryAfter?: number,
  ) {
    super(message, options,);
    this.name = "ProviderError";
    this.statusCode = statusCode;
    this.retryable = retryable;
    this.retryAfter = retryAfter;
  }
}

/** */
export class ProviderAuthError extends ProviderError {
  /**
   * @param message
   * @param options
   */
  constructor(message = "API key invalid", options?: ErrorOptions,) {
    super(message, options, 401, false, undefined,);
    this.name = "ProviderAuthError";
  }
}

/** */
export class ProviderRateLimitError extends ProviderError {
  /**
   * @param retryAfter
   * @param options
   */
  constructor(retryAfter?: number, options?: ErrorOptions,) {
    super("Rate limited", options, 429, true, retryAfter,);
    this.name = "ProviderRateLimitError";
  }
}

// ── Model metadata ────────────────────────────────────────

/**
 * Provider-reported model metadata. Advisory only — not authoritative.
 * Populated from the provider's model listing when available
 * (e.g. OpenAI-compatible /v1/models). Absent fields mean "unknown".
 */
export interface ModelInfo {
  /** Provider-specific model identifier */
  id: string;
  /** Owning org/creator, if reported */
  ownedBy?: string;
  /** Context window size in tokens, if reported */
  contextWindow?: number;
  /** Max output tokens, if reported */
  maxOutput?: number;
  /** Whether the model supports thinking/reasoning */
  thinking?: boolean;
  /** Modalities supported (e.g. "text", "image", "audio") */
  modalities?: string[];
  /** Input/output content kinds reported by honkbox-style model entries */
  modality?: { input?: string[]; output?: string[] };
  /** Whether tool/function calling is supported */
  toolCalling?: boolean;
  /** Parameter size if reported or parseable from id (e.g. "8B", "70B") */
  paramSize?: string;
  /** $/1M components derived from a catalog pricing object, when reported */
  pricePer1M?: PricingPer1M;
  /** Raw provider-reported object (passthrough, advisory) */
  raw?: Record<string, unknown>;
}

// ── Provider interface ────────────────────────────────────

/** */
export interface LLMProvider {
  readonly capabilities: ProviderCapabilities;

  /** Non-streaming generation */
  complete(req: GenerateRequest,): Promise<GenerateResponse>;

  /** Streaming generation — calls handler per chunk */
  stream(req: GenerateRequest, handler: StreamHandler,): Promise<GenerateResponse>;

  /** Health check */
  healthCheck(): Promise<{
    status: "ok" | "degraded" | "down";
    model?: string;
    latencyMs?: number;
    error?: string;
  }>;

  /** List available models with provider-reported metadata (GET /v1/models) */
  listModels(): Promise<ModelInfo[]>;

  /** Generate embeddings (optional — memory system) */
  embed?(input: string | string[],): Promise<number[][]>;
}
