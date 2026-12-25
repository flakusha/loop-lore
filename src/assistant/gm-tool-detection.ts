// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * GM Tool Detection
 *
 * AUX-LLM detection for when a user requests GM tool execution in a
 * GM-mode chat. Feeds into the assistant command execution pipeline so
 * natural-language tool requests ("roll a d20", "check my stats") route
 * to the same handlers as slash commands (/roll, /stats).
 *
 * AUX LLM constraints (enforced by the shared aux-pipeline runner):
 * - 50-100 max tokens (JSON response only)
 * - 0.0 temperature (deterministic)
 * - 2s timeout (fail fast, don't block chat)
 * - Graceful degradation on error (no tool detected)
 * - BYO apiKey parity via resolveProvider (user → chat/actor → server)
 */
import type { Kysely, } from "kysely";
import { callAux, } from "../aux-pipeline";
import { resolveClassifierPrompt, } from "../aux-pipeline/class-template-resolver";
import type { Config, } from "../config/schema";
import type { DB, } from "../db/schema";
import { getLogger, } from "../logger";
import { clampUnit, jsonParseOr, } from "../utils";
import { emitAssistantTrace, isAssistantTraceEnabled, } from "./workflow-routing";

/** Param keys whose values must never appear in a trace, even summarized. */
const SENSITIVE_PARAM_KEY = /token|secret|password|passwd|api[-_]?key|auth|credential|prompt|content|message/i;

/**
 * Redacted args summary for traces (S2): raw values are never emitted —
 * strings/arrays become `<type>(len=N)`, scalars their type, and
 * sensitive-keyed values `[REDACTED]`. Keys sorted for determinism.
 * @param params - Detected tool params (may contain secrets/free text)
 * @returns Summary safe to log
 */
export function summarizeGmToolArgs(params: Record<string, unknown>,): Record<string, string> {
  const summary: Record<string, string> = {};
  for (const key of Object.keys(params,).sort()) {
    if (SENSITIVE_PARAM_KEY.test(key,)) {
      summary[key] = "[REDACTED]";
      continue;
    }

    const value = params[key];
    summary[key] = Array.isArray(value,)
      ? `array(len=${value.length})`
      : typeof value === "string"
      ? `string(len=${value.length})`
      : value === null
      ? "null"
      : typeof value;
  }

  return summary;
}

/** Confirmation state recorded on a GM tool trace fact (S2). */
export type GmToolConfirmation = "not-reached" | "guard-approved" | "guard-denied";

/** Secret-free trace fact for one GM tool attempt (S2). */
export interface GmToolTraceFact {
  tool: GmToolName;
  command: string | undefined;
  confidence: number;
  confirmation: GmToolConfirmation;
  outcome: string;
  argsSummary: Record<string, string>;
}

/** Build a GM tool trace fact from a detection (pure; args redacted). */
export function buildGmToolTrace(
  detection: GmToolDetection,
  opts: { command?: string; confirmation: GmToolConfirmation; outcome: string },
): GmToolTraceFact {
  return {
    tool: detection.name,
    command: opts.command,
    confidence: detection.confidence,
    confirmation: opts.confirmation,
    outcome: opts.outcome,
    argsSummary: summarizeGmToolArgs(detection.params,),
  };
}

/** Verdict returned by the GM-tool keyword pre-gate. */
export type GmToolGateVerdict = "candidate" | "skip";

/**
 * Keyword pre-gate for GM-tool detection.
 */
export function gmToolKeywordGate(content: string,): GmToolGateVerdict {
  const text = typeof content === "string" ? content : "";
  const patterns: RegExp[] = [
    /\broll\b/i,
    /\bstats\b/i,
    /\bcheck\s+(my|your|the)?\s*(stats|inventory|hp|health)\b/i,
    /\bgenerate\s+(an?\s+)?(npc|item|character|event|location)\b/i,
    /\bcreate\s+(an?\s+)?(npc|item|character|event|location)\b/i,
    /\bmodify\s+(the\s+)?world\b/i,
    /\btrigger\s+(an?\s+)?event\b/i,
    /\bsummarize\b/i,
    /\b(npc|merchant|item|character|location|event)\b/i,
  ];

  return patterns.some((p,) => p.test(text,)) ? "candidate" : "skip";
}

function isGmToolKeywordGateEnabled(config: Config,): boolean {
  try {
    const c = config as unknown as Record<string, unknown>;
    if (typeof c?.gmToolKeywordGate === "boolean") { return c.gmToolKeywordGate as boolean; }
    if (typeof c?.gmToolKeywordPreGate === "boolean") { return c.gmToolKeywordPreGate as boolean; }
    const assistant = c?.assistant as Record<string, unknown> | undefined;
    if (typeof assistant?.gmToolKeywordGate === "boolean") { return assistant.gmToolKeywordGate as boolean; }
    if (typeof assistant?.gmToolKeywordPreGate === "boolean") { return assistant.gmToolKeywordPreGate as boolean; }
    const features = c?.features as Record<string, unknown> | undefined;
    if (typeof features?.gmToolKeywordGate === "boolean") { return features.gmToolKeywordGate as boolean; }
    if (typeof features?.gmToolKeywordPreGate === "boolean") { return features.gmToolKeywordPreGate as boolean; }
    return true;
  } catch {
    return true;
  }
}

export { isGmToolKeywordGateEnabled, };

/** GM tool names the detector may resolve to. */
export const GM_TOOL_NAMES = [
  "roll_dice",
  "check_stats",
  "generate_npc",
  "generate_item",
  "modify_world",
  "trigger_event",
  "summarize",
  "none",
] as const;

/** A single GM tool name. `"none"` means no tool was requested. */
export type GmToolName = (typeof GM_TOOL_NAMES)[number];

/** Parsed result of GM tool detection. */
export interface GmToolDetection {
  /** Whether a tool was requested (false when name is "none"). */
  requested: boolean;
  /** Detected tool name, or "none". */
  name: GmToolName;
  /** Tool parameters extracted from the message. */
  params: Record<string, unknown>;
  /** Model confidence (0.0–1.0). */
  confidence: number;
  /** Detection source: "aux-llm" on success, "none" on failure/no tool. */
  source: "aux-llm" | "none";
}

const VALID_TOOL_NAMES = new Set<string>(GM_TOOL_NAMES,);

/**
 * Parse and validate a raw AUX-LLM JSON response into a {@link GmToolDetection}.
 *
 * Pure and side-effect free — unit-testable without a live provider.
 * @param content - Raw LLM response text
 * @returns Detection, or null if the response is malformed or the tool name is unknown
 */
export function parseGmToolDetection(content: string,): GmToolDetection | null {
  const parsed = jsonParseOr<{ toolCall?: { name?: unknown; params?: unknown; confidence?: unknown } }>(
    content,
    {},
  );

  const toolCall = parsed.toolCall;
  if (!toolCall || typeof toolCall !== "object") { return null; }

  const name = typeof toolCall.name === "string" ? toolCall.name : "";
  if (!VALID_TOOL_NAMES.has(name,)) { return null; }

  const params = toolCall.params && typeof toolCall.params === "object" && !Array.isArray(toolCall.params,)
    ? (toolCall.params as Record<string, unknown>)
    : {};

  // Confidence is contractually `[0, 1]`; clamp out-of-range values and fall
  // back to 0.5 for non-finite input so downstream heuristics that branch on
  // confidence thresholds cannot be tricked by prompt-injected tool-result JSON.
  const rawConfidence = typeof toolCall.confidence === "number" ? toolCall.confidence : 0.5;

  return {
    requested: name !== "none",
    name: name as GmToolName,
    params,
    confidence: clampUnit(rawConfidence,),
    source: "aux-llm",
  };
}

/**
 * Detect a GM tool request in a user message via the auxiliary model.
 * @param content - User message text
 * @param config - Application config
 * @param db - Kysely instance
 * @param userId - User ID for BYO apiKey resolution
 * @param chatId - Chat ID for telemetry context
 * @returns Detection, or null on any failure (no AUX role, timeout, parse error)
 */
export async function detectGmTool(
  content: string,
  config: Config,
  db: Kysely<DB>,
  userId?: string,
  chatId?: string,
): Promise<GmToolDetection | null> {
  // Pack template > systemPrompts.gmTool override > code default.

  const { prompt, params, } = await resolveClassifierPrompt({
    config,
    db,
    task: "gm-tool",
    chatId,
  },);

  const messages: { role: "system" | "user"; content: string }[] = [
    { role: "system" as const, content: prompt, },
    { role: "user" as const, content: content.slice(0, 500,), },
  ];

  // Shared AUX policy via the task registry; pack params win when selected.
  const response = await callAux("gm-tool", config, db, messages, {
    userId,
    chatId,
    ...params,
  },);

  if (!response) { return null; }

  const detection = parseGmToolDetection(response.content,);
  if (!detection) {
    getLogger()
      .child({ module: "gm-tool-detection", },)
      .debug("AUX LLM returned an unparseable GM tool detection, treating as none",);

    return null;
  }

  if (isAssistantTraceEnabled()) {
    emitAssistantTrace("gm-tool-detection", {
      ...buildGmToolTrace(detection, {
        confirmation: "not-reached",
        outcome: detection.requested ? "detected" : "none",
      },),
    },);
  }

  return detection;
}
