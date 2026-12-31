// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Small value helpers, turn-time bounds, and aux telemetry parsing.
 */
import { isRecord, jsonParseOr, } from "../utils";
import { toDate, } from "../utils/date";
import {
  type AuxEventRow,
  MAX_TEXT_FIELD_CHARS,
  type TraceAttemptRow,
  type TraceAuxCall,
  type TraceMessageRow,
} from "./trace-types";

export function toMs(value: string | null | undefined,): number | null {
  if (!value) { return null; }
  const ms = toDate(value,).getTime();
  return Number.isFinite(ms,) ? ms : null;
}

export function truncateText(value: string | null | undefined, max: number,): string | null {
  if (typeof value !== "string") { return null; }
  return value.length > max ? value.slice(0, max,) : value;
}

export function finiteNumber(value: unknown,): number {
  return typeof value === "number" && Number.isFinite(value,) ? value : 0;
}

export function nonNegativeNumber(value: unknown,): number {
  return typeof value === "number" && Number.isFinite(value,) && value >= 0 ? value : 0;
}

export function collectTurnTimes(
  messages: readonly TraceMessageRow[],
  attempts: readonly TraceAttemptRow[],
): { min: number; max: number } {
  const times: number[] = [];
  for (const row of messages) {
    const ms = toMs(row.created_at,);
    if (ms !== null) { times.push(ms,); }
  }

  for (const row of attempts) {
    const start = toMs(row.started_at,);
    if (start !== null) { times.push(start,); }
    const end = toMs(row.completed_at,);
    if (end !== null) { times.push(end,); }
  }

  if (times.length === 0) {
    const now = Date.now();
    return { min: now, max: now, };
  }

  return { min: Math.min(...times,), max: Math.max(...times,), };
}

export function parseAuxEvent(row: AuxEventRow,): TraceAuxCall | null {
  const data = jsonParseOr<unknown>(row.event_data, null,);
  if (!isRecord(data,)) { return null; }
  const promptTokens = nonNegativeNumber(data["promptTokens"],);
  const completionTokens = nonNegativeNumber(data["completionTokens"],);
  return {
    id: row.id,
    eventType: "aux.call",
    task: truncateText(typeof data["task"] === "string" ? data["task"] : "", MAX_TEXT_FIELD_CHARS,) ?? "",
    role: typeof data["role"] === "string" ? truncateText(data["role"], MAX_TEXT_FIELD_CHARS,) : null,
    model: typeof data["model"] === "string" ? truncateText(data["model"], MAX_TEXT_FIELD_CHARS,) : null,
    provider: typeof data["provider"] === "string" ? truncateText(data["provider"], MAX_TEXT_FIELD_CHARS,) : null,
    latencyMs: nonNegativeNumber(data["latencyMs"],),
    success: data["success"] === true,
    promptTokens,
    completionTokens,
    transport: typeof data["transport"] === "string"
      ? truncateText(data["transport"], MAX_TEXT_FIELD_CHARS,)
      : null,
    errorCategory: classifyAuxError(data["error"],),
    createdAt: row.created_at,
  };
}

export function classifyAuxError(value: unknown,): string | null {
  if (typeof value !== "string" || value.length === 0) { return null; }
  const lower = value.toLowerCase();
  if (lower.includes("timeout",) || lower.includes("timed out",)) { return "timeout"; }
  if (lower.includes("429",) || lower.includes("rate limit",)) { return "rate_limit"; }
  if (lower.includes("401",) || lower.includes("403",) || lower.includes("auth",) || lower.includes("api key",)) {
    return "auth_failure";
  }

  if (
    lower.includes("json",) || lower.includes("schema",) || lower.includes("parse",) ||
    lower.includes("validation",)
  ) {
    return "schema_validation";
  }

  return "other";
}
