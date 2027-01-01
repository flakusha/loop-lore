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
import { isRecord, } from "../utils.ts";
import { symbol, symbolFor, type SymbolName, type SymbolTier, } from "../utils/symbols";

/** Harness read shapes that get structured human output. */
export type HarnessHumanKind =
  | "runs"
  | "run"
  | "queue"
  | "escalations"
  | "reports"
  | "stats"
  | "usage"
  | "permissions"
  | "models"
  | "settings";

type Row = Record<string, unknown>;

function field(value: unknown, fallback = "",): string {
  if (value === null || value === undefined) { return fallback; }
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

function formatQueueOccupancy(data: unknown, tier: SymbolTier | undefined,): string[] {
  if (!isRecord(data,) || !Array.isArray(data.occupancy,) || !data.occupancy.every(isRecord,)) {
    return [];
  }

  return data.occupancy.map((row,) =>
    `${glyph("bullet", tier,)} ${field(row.profile,)}  queued ${numberOr(row.queued, 0,)}  running ${
      numberOr(row.running, 0,)
    }`
  );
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

function formatCounts(row: Row,): string {
  return `${numberOr(row.runs, 0,)} runs  ${numberOr(row.failures, 0,)} failures  ${numberOr(row.avgMs, 0,)}ms avg  ${
    numberOr(row.tokensIn, 0,) + numberOr(row.tokensOut, 0,)
  }tok  $${field(row.costUsd,)}`;
}

function formatCountGroups(data: Row, tier: SymbolTier | undefined,): string[] {
  const lines: string[] = [];
  for (
    const [label, key,] of [
      ["model", "byModel",],
      ["task", "byTaskType",],
      ["pattern", "byPattern",],
    ] as const
  ) {
    const rows = data[key];
    if (!Array.isArray(rows,) || !rows.every(isRecord,)) { continue; }
    for (const row of rows) {
      lines.push(
        `${glyph("bullet", tier,)} ${label} ${field(row[label === "task" ? "taskType" : label],)}  ${
          formatCounts(row,)
        }`,
      );
    }
  }

  const gaps = data.toolingGaps;
  if (Array.isArray(gaps,) && gaps.every(isRecord,)) {
    for (const row of gaps) {
      lines.push(`${glyph("warning", tier,)} gap ${field(row.toolingGap,)}  count ${field(row.count,)}`,);
    }
  }

  return lines;
}

function formatStatsHuman(data: Row, tier: SymbolTier | undefined,): string | undefined {
  if (!isRecord(data.totals,)) { return undefined; }
  return [
    `${glyph("runOk", tier,)} totals  ${formatCounts(data.totals,)}`,
    ...formatCountGroups(data, tier,),
  ].join("\n",);
}

function formatUsageRow(row: Row, tier: SymbolTier | undefined,): string {
  const open = row.breakerOpen === true;
  return `${glyph(open ? "warning" : "runOk", tier,)} ${field(row.profile,)}  breaker ${
    open ? "open" : "closed"
  }  trips ${numberOr(row.breakerTrips, 0,)}  cooldown ${numberOr(row.breakerCooldownRemainingMs, 0,)}ms  dispatches ${
    field(row.dispatchesInWindow, "-",)
  }  tokens ${field(row.tokensInDay, "-",)}`;
}

function formatPermissionRow(row: Row, tier: SymbolTier | undefined,): string {
  // Raw ACP `input` is deliberately omitted: operator/tool payloads can carry secrets.
  const reason = row.undeliverableReason == null ? "" : `  ${field(row.undeliverableReason,)}`;
  return `${glyph("warning", tier,)} ${field(row.id,)}  ${field(row.profile,)}  ${field(row.tool,)}  ${
    field(row.cwd,)
  }  ${field(row.arrival,)}${reason}`;
}

function formatModelRow(row: Row, tier: SymbolTier | undefined,): string {
  const marker = glyph(row.source === "harness" ? "runOk" : "bullet", tier,);
  const caps = isRecord(row.capabilities,)
    ? `  ctx ${field(row.capabilities.contextWindow, "-",)}  tools ${
      row.capabilities.supportsTools === true ? "yes" : "no"
    }`
    : "";

  const reason = row.reason === undefined ? "" : `  ${field(row.reason,)}`;
  return `${marker} ${field(row.profile,)}/${field(row.harness,)}  ${field(row.model,)}  ${
    field(row.source,)
  }${caps}${reason}`;
}

function formatSettingsHuman(data: Row, tier: SymbolTier | undefined,): string | undefined {
  if (
    typeof data.enabled !== "boolean" ||
    !Array.isArray(data.profiles,) ||
    !data.profiles.every(isRecord,)
  ) {
    return undefined;
  }

  const lines = [
    `${glyph(data.enabled ? "checkboxOn" : "checkboxOff", tier,)} harness ${data.enabled ? "enabled" : "disabled"}`,
  ];

  if (typeof data.repoAccessEnabled === "boolean") {
    lines.push(
      `${glyph(data.repoAccessEnabled ? "warning" : "checkboxOff", tier,)} repo access ${
        data.repoAccessEnabled ? "enabled" : "disabled"
      }`,
    );
  }

  if (data.profiles.length === 0) { return [...lines, emptyRow("profiles", tier,),].join("\n",); }

  for (const row of data.profiles) {
    const enabled = row.enabled === true;
    const availability = isRecord(row.availability,)
      ? row.availability.available === true
        ? "available"
        : `unavailable: ${field(row.availability.reason,)}`
      : "unknown";

    lines.push(
      `${glyph(enabled ? "checkboxOn" : "checkboxOff", tier,)} ${field(row.name,)}  ${field(row.flavor,)}  ${
        enabled ? "enabled" : "disabled"
      }  ${availability}${row.fileCommandRequired === true ? "  command required" : ""}`,
    );
  }

  return lines.join("\n",);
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

  if (kind === "stats") {
    return isRecord(data,) ? formatStatsHuman(data, tier,) : undefined;
  }

  if (kind === "settings") {
    return isRecord(data,) ? formatSettingsHuman(data, tier,) : undefined;
  }

  const rows = rowsOf(data,);
  if (rows === undefined) { return undefined; }

  switch (kind) {
    case "runs":
      return rows.length === 0
        ? emptyRow("runs", tier,)
        : rows.map((row,) => formatRunRow(row, tier,)).join("\n",);
    case "queue": {
      const rowsText = rows.length === 0
        ? emptyRow("queue turns", tier,)
        : rows.map((row,) => formatQueueRow(row, tier,)).join("\n",);

      return [rowsText, ...formatQueueOccupancy(data, tier,),].join("\n",);
    }

    case "escalations":
      return rows.length === 0
        ? emptyRow("escalations", tier,)
        : rows.map((row,) => formatEscalationRow(row, tier,)).join("\n",);
    case "reports":
      return rows.length === 0
        ? emptyRow("reports", tier,)
        : rows.map((row,) => formatReportRow(row, tier,)).join("\n",);
    case "usage":
      return rows.length === 0
        ? emptyRow("usage rows", tier,)
        : rows.map((row,) => formatUsageRow(row, tier,)).join("\n",);
    case "permissions":
      return rows.length === 0
        ? emptyRow("permissions", tier,)
        : rows.map((row,) => formatPermissionRow(row, tier,)).join("\n",);
    case "models":
      return rows.length === 0
        ? emptyRow("models", tier,)
        : rows.map((row,) => formatModelRow(row, tier,)).join("\n",);
  }
}
