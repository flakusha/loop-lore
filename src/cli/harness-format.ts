// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Human-readable rows for headless `lolo harness` list/detail responses.
 *
 * Rows are prefixed with semantic symbols from the shared symbol module so
 * the CLI honors `LOOP_LORE_SYMBOLS`, `[tui].symbols`, locale and TTY rules
 * exactly like the TUI. Unknown shapes return undefined so `emit` falls back
 * to the existing `formatHuman` renderer.
 */
import { symbol, symbolFor, type SymbolName, type SymbolTier, } from "../utils/symbols";

/** Harness read shapes that get structured human output. */
export type HarnessHumanKind = "runs" | "run" | "queue" | "escalations" | "reports";

type Row = Record<string, unknown>;

function isRecord(value: unknown,): value is Row {
  return value !== null && typeof value === "object" && !Array.isArray(value,);
}

function field(value: unknown,): string {
  if (value === null || value === undefined) { return ""; }
  return String(value,).replace(/\s+/g, " ",).trim();
}

function numberOr(value: unknown, fallback: number,): number {
  return typeof value === "number" && Number.isFinite(value,) ? value : fallback;
}

function glyph(name: SymbolName, tier: SymbolTier | undefined,): string {
  return tier === undefined ? symbol(name,) : symbolFor(name, tier,);
}

function rowsOf(data: unknown,): Row[] | undefined {
  if (!isRecord(data,) || !Array.isArray(data.items,) || !data.items.every(isRecord,)) { return undefined; }
  return data.items;
}

function emptyRow(label: string, tier: SymbolTier | undefined,): string {
  return `${glyph("bullet", tier,)} no ${label}`;
}

function formatRunRow(row: Row, tier: SymbolTier | undefined,): string {
  const marker = glyph(row.result === "ok" ? "runOk" : "runFail", tier,);
  const tokens = numberOr(row.tokensIn, 0,) + numberOr(row.tokensOut, 0,);
  const duration = typeof row.durationMs === "number" ? `${row.durationMs}ms` : "-";
  return `${marker} ${field(row.runId,)}  ${field(row.result,)}  ${field(row.taskType,)}  ${
    field(row.model,)
  }  ${duration}  ${tokens}tok  ${field(row.task,)}`;
}

function formatRunDetail(data: Row, tier: SymbolTier | undefined,): string {
  const marker = glyph(data.result === "ok" ? "runOk" : "runFail", tier,);
  const tokens = numberOr(data.tokensIn, 0,) + numberOr(data.tokensOut, 0,);
  const duration = typeof data.durationMs === "number" ? `${data.durationMs}ms` : "-";
  const lines = [
    `${marker} ${field(data.runId,)}  ${field(data.result,)}  ${field(data.taskType,)}  ${field(data.model,)}`,
    `${glyph("bullet", tier,)} ${field(data.task,)}`,
    `${glyph("bullet", tier,)} ${duration}  ${tokens}tok  $${field(data.costUsd,)}`,
  ];

  if (typeof data.error === "string" && data.error.length > 0) {
    lines.push(`${glyph("warning", tier,)} ${field(data.error,)}`,);
  }

  if (typeof data.pattern === "string" && data.pattern.length > 0) {
    lines.push(`${glyph("bullet", tier,)} pattern ${field(data.pattern,)}`,);
  }

  if (Array.isArray(data.tools,) && data.tools.length > 0) {
    lines.push(`${glyph("bullet", tier,)} tools ${data.tools.map((tool,) => field(tool,)).join(", ",)}`,);
  }

  return lines.join("\n",);
}

function formatQueueRow(row: Row, tier: SymbolTier | undefined,): string {
  const status = field(row.status,);
  const marker = status === "completed"
    ? glyph("runOk", tier,)
    : status === "failed"
    ? glyph("warning", tier,)
    : status === "running"
    ? glyph("cursor", tier,)
    : glyph("bullet", tier,);

  // The prompt is deliberately omitted: operator-supplied text can carry secrets.
  return `${marker} ${field(row.id,)}  ${field(row.profile,)}  ${status}  prio ${field(row.priority,)}  ${
    field(row.chatId,)
  }`;
}

function formatEscalationRow(row: Row, tier: SymbolTier | undefined,): string {
  return `${glyph("warning", tier,)} ${field(row.id,)}  ${field(row.kind,)}  ${field(row.subjectId,)}  ${
    field(row.targetPath,)
  }  ${field(row.rationale,)}`;
}

function formatReportRow(row: Row, tier: SymbolTier | undefined,): string {
  return `${glyph("bullet", tier,)} ${field(row.id,)}  ${field(row.source,)}/${field(row.category,)}  ${
    field(row.tool,)
  }  count ${field(row.count,)}  ${field(row.detail,)}`;
}

/**
 * Render a harness list/detail response as human rows.
 * @param kind - response family from the harness command
 * @param data - parsed API response data
 * @param tier - optional glyph tier override (defaults to runtime resolution)
 * @returns rendered text, or undefined when the response shape is unexpected
 */
export function formatHarnessHuman(
  kind: HarnessHumanKind,
  data: unknown,
  tier?: SymbolTier,
): string | undefined {
  if (kind === "run") {
    if (!isRecord(data,) || typeof data.runId !== "string") { return undefined; }
    return formatRunDetail(data, tier,);
  }

  const rows = rowsOf(data,);
  if (rows === undefined) { return undefined; }

  switch (kind) {
    case "runs":
      return rows.length === 0
        ? emptyRow("runs", tier,)
        : rows.map((row,) => formatRunRow(row, tier,)).join("\n",);
    case "queue":
      return rows.length === 0
        ? emptyRow("queue turns", tier,)
        : rows.map((row,) => formatQueueRow(row, tier,)).join("\n",);
    case "escalations":
      return rows.length === 0
        ? emptyRow("escalations", tier,)
        : rows.map((row,) => formatEscalationRow(row, tier,)).join("\n",);
    case "reports":
      return rows.length === 0
        ? emptyRow("reports", tier,)
        : rows.map((row,) => formatReportRow(row, tier,)).join("\n",);
  }
}
