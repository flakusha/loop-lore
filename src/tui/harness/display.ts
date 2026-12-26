// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeJsonStringify, } from "../../utils";
import { symbol, } from "../../utils/symbols";
import { truncateWithEllipsis, } from "../../utils/text";
import { escapeMarkup, } from "../markup";
import type { Escalation, PendingPermission, QueuedTurn, SandboxFiles, SettingsProfile, } from "./api";
import type {
  HarnessProfileUsage,
  HarnessResult,
  HarnessRunDetail,
  HarnessRunSummary,
  HarnessSettingsView,
  HarnessStats,
} from "./types";

const MAX_TASK_LEN = 48;
/** Longest raw-input preview kept on one pending-ask line. */
const MAX_INPUT_PREVIEW = 60;
/** Highest ms that still renders as `NN.Ns`; 59_950 rounds up to a full minute. */
const LAST_SUB_MINUTE_MS = 59_950;

/**
 * Format duration in milliseconds to a human-readable string.
 * @param ms
 * @returns the duration as `NNms`, `NN.Ns` or `NmSSs`.
 */
export function formatDuration(ms: number,): string {
  if (ms < 1000) { return `${ms}ms`; }
  if (ms < LAST_SUB_MINUTE_MS) { return `${(ms / 1000).toFixed(1,)}s`; }
  const m = Math.floor(ms / 60_000,);
  const s = Math.floor((ms % 60_000) / 1000,);
  return `${m}m${s}s`;
}

/**
 * Truncate a task string to at most MAX_TASK_LEN characters, appending "…"
 * when truncation occurs.
 * @param task
 * @returns the task, shortened with a trailing ellipsis when too long.
 */
export function truncateTask(task: string,): string {
  return truncateWithEllipsis(task, MAX_TASK_LEN,);
}

/**
 * Result marker glyph: the active set failure glyph for errors, success glyph otherwise.
 * @param summary
 * @param summary.result
 * @returns the green or red blessed marker for that result.
 */
export function resultMarker(summary: { result: HarnessResult },): string {
  return summary.result !== "ok"
    ? `{red-fg}${symbol("runFail",)}{/red-fg}`
    : `{green-fg}${symbol("runOk",)}{/green-fg}`;
}

/**
 * Format a run summary as a one-line blessed markup string for list display.
 * Shape: `✔/✘  1m23s  task-name  [model]  result  +Ntok  $0.00`
 * @param summary
 * @returns the blessed markup line for the runs list.
 */
export function formatRunLine(summary: HarnessRunSummary,): string {
  const marker = resultMarker(summary,);
  const dur = formatDuration(summary.durationMs,);
  const task = truncateTask(summary.task,);
  const model = summary.model;
  const result = summary.result;
  const tokens = summary.tokensIn + summary.tokensOut;
  const cost = summary.costUsd < 0.001
    ? "$<0.001"
    : `$${summary.costUsd.toFixed(summary.costUsd < 0.01 ? 3 : 2,)}`;

  return `${marker}  ${dur}  ${escapeMarkup(task,)}  {blue-fg}[${escapeMarkup(model,)}]{/blue-fg}  ${
    escapeMarkup(result,)
  }  +${tokens}t  ${cost}`;
}

/**
 * Format a run detail as a multi-line blessed markup block for the info panel.
 * @param detail
 * @returns the newline-joined blessed markup block for the info panel.
 */
export function formatRunDetail(detail: HarnessRunDetail,): string {
  const marker = resultMarker(detail,);
  const ts = detail.ts ? detail.ts.slice(0, 19,).replace("T", " ",) : "—";
  const dur = formatDuration(detail.durationMs,);

  const lines: string[] = [
    `{bold}Run:{/bold} ${escapeMarkup(detail.runId,)}`,
    `{bold}Time:{/bold} ${ts}  {bold}Duration:{/bold} ${dur}`,
    `{bold}Task:{/bold} ${escapeMarkup(detail.task,)}`,
    `{bold}Type:{/bold} ${escapeMarkup(detail.taskType,)}  {bold}Model:{/bold} ${escapeMarkup(detail.model,)}`,
    `{bold}Result:{/bold} ${marker} ${escapeMarkup(detail.result,)}`,
  ];

  if (detail.error) {
    lines.push(`{bold}Error:{/bold} {red-fg}${escapeMarkup(detail.error,)}{/red-fg}`,);
  }

  lines.push(
    `{bold}Tokens:{/bold} +${detail.tokensIn}in / +${detail.tokensOut}out  {bold}Cost:{/bold} $${
      detail.costUsd.toFixed(4,)
    }`,
    `{bold}Tools:{/bold} ${detail.toolCount} (${escapeMarkup(detail.tools.join(", ",),)})`,
    `{bold}Pattern:{/bold} ${escapeMarkup(detail.pattern,)}${
      detail.patternDetail ? ` / ${escapeMarkup(detail.patternDetail,)}` : ""
    }`,
  );

  if (detail.toolingGap) {
    lines.push(`{bold}Tooling gap:{/bold} ${escapeMarkup(detail.toolingGap,)}`,);
  }

  lines.push(
    `{bold}Branch:{/bold} ${escapeMarkup(detail.branch ?? "—",)}  {bold}SHA:{/bold} ${
      detail.gitSha ? escapeMarkup(detail.gitSha.slice(0, 7,),) : "—"
    }`,
    `{bold}PID:{/bold} ${detail.pid != null ? detail.pid : "—"}  {bold}Turn:{/bold} ${
      escapeMarkup(detail.turnId ?? "—",)
    }`,
  );

  if (detail.msg) {
    lines.push(`{bold}Msg:{/bold} ${escapeMarkup(detail.msg,)}`,);
  }

  return lines.join("\n",);
}

/**
 * Return an empty-state line when the runs list is empty.
 * @returns the empty-state markup line.
 */
export function formatEmptyRuns(): string {
  return "{cyan-fg}No harness runs recorded yet.{/cyan-fg}";
}

/**
 * Render the raw `session/request_permission` params as one short line.
 * @param input - the harness's raw params (shape is deliberately untyped)
 * @returns a single-line, width-safe preview of the ask's input
 */
export function formatPermissionInput(input: unknown,): string {
  if (input === null || input === undefined) { return "—"; }

  let text: string;
  if (typeof input === "string") {
    text = input;
  } else {
    const encoded = safeJsonStringify(input,);
    text = encoded.ok ? encoded.value : String(input,);
  }

  const flat = text.replace(/\s+/g, " ",).trim();
  if (flat.length === 0) { return "—"; }

  return flat.length > MAX_INPUT_PREVIEW ? `${flat.slice(0, MAX_INPUT_PREVIEW - 1,)}…` : flat;
}

/**
 * Format one pending permission ask as a one-line blessed markup string.
 * Shape: `profile  tool  cwd  input-preview`
 * @param pending
 * @returns the blessed markup line for the pending-requests block.
 */
export function formatPendingPermission(pending: PendingPermission,): string {
  const tool = pending.tool ?? "—";
  return `${escapeMarkup(pending.profile,)}  {blue-fg}${escapeMarkup(tool,)}{/blue-fg}  ${
    escapeMarkup(pending.cwd,)
  }  {gray-fg}${escapeMarkup(formatPermissionInput(pending.input,),)}{/gray-fg}`;
}

export function formatStats(stats: HarnessStats,): string {
  const { totals, byModel, byTaskType, } = stats;
  const lines: string[] = [
    `{bold}Stats{/bold}  {bold}Runs:{/bold} ${totals.runs}  {bold}Failures:{/bold} ${totals.failures}  {bold}Cost:{/bold} $${
      totals.costUsd.toFixed(4,)
    }`,
  ];

  if (byModel.length > 0) {
    lines.push(`{bold}By model:{/bold} ${byModel.map((m,) => `${m.model}=${m.runs}`).join(", ",)}`,);
  }

  if (byTaskType.length > 0) {
    lines.push(`{bold}By type:{/bold} ${byTaskType.map((t,) => `${t.taskType}=${t.runs}`).join(", ",)}`,);
  }

  return lines.join("\n",);
}

/**
 * Format the unified usage view (the same rows the admin panel reads).
 * @param rows - per-profile usage and remaining budget
 * @returns blessed markup lines for the TUI panel
 */
export function formatUsage(rows: HarnessProfileUsage[] | undefined,): string {
  if (!Array.isArray(rows,) || rows.length === 0) { return "{gray-fg}Usage: no profiles{/gray-fg}"; }

  return [
    "{bold}Usage{/bold}",
    ...rows.map((row,) => {
      const tokens = row.remainingTokensInDay === null
        ? "unlimited"
        : `${row.remainingTokensInDay}/${row.tokensPerDayCap ?? "—"} tokens left`;

      const rpm = row.remainingDispatches === null
        ? "unlimited"
        : `${row.remainingDispatches}/${row.rpmCap ?? "—"} rpm left`;

      return `${escapeMarkup(row.profile,)}  ${tokens}  ${rpm}  breaker ${row.breakerOpen ? "open" : "closed"}`;
    },),
  ].join("\n",);
}

/**
 * Format one queued turn. The prompt is deliberately omitted: it is
 * operator-supplied text and can carry secrets.
 * @param turn - a listed turn
 * @returns one blessed markup line
 */
export function formatQueueTurn(turn: QueuedTurn,): string {
  return `${escapeMarkup(turn.profile,)}  {blue-fg}${escapeMarkup(turn.status,)}{/blue-fg}  prio ${turn.priority}  ${
    escapeMarkup(turn.chatId,)
  }  ${escapeMarkup(turn.id.slice(0, 8,),)}`;
}

/**
 * Format one pending escalation. Rationale is shortened with the same
 * single-line preview the permission rows use.
 * @param item - a parked repo-access request
 * @returns one blessed markup line
 */
export function formatEscalation(item: Escalation,): string {
  return `${escapeMarkup(item.kind,)}  ${escapeMarkup(item.subjectId,)}  ${escapeMarkup(item.targetPath,)}  {gray-fg}${
    escapeMarkup(formatPermissionInput(item.rationale,),)
  }{/gray-fg}`;
}

/**
 * Format the master-switch line of the harness settings view.
 * @param settings - the decoded settings response
 * @returns one blessed markup line
 */
export function formatSettingsSummary(settings: HarnessSettingsView,): string {
  const repo = settings.repoAccessEnabled === undefined ? "—" : settings.repoAccessEnabled ? "on" : "off";
  return `{bold}Harness settings{/bold}  enabled ${settings.enabled ? "on" : "off"}  repoAccess ${repo}`;
}

/**
 * Format one settings profile row (name, flavor, ToS state, ToS note key).
 * @param profile - one configured harness profile
 * @returns one blessed markup line
 */
/**
 * Format one configured profile row: name, flavor, acknowledgement and the
 * availability verdict the server probed.
 * @param profile - one profile from the settings view
 * @param acked - local draft acknowledgement state
 * @returns blessed markup for the settings block
 */
export function formatSettingRow(profile: SettingsProfile, acked = profile.tosGrayzoneAcknowledged,): string {
  const status = profile.availability;
  const availability = status.available
    ? status.version === null || status.version === undefined
      ? "available"
      : `available ${escapeMarkup(status.version,)}`
    : `unavailable ${escapeMarkup(status.reason ?? "",)}`;

  const acknowledgement = acked ? "[x] ack (acknowledged)" : "[ ] ack (unacknowledged)";

  return `{cyan-fg}${escapeMarkup(profile.name,)}{/cyan-fg}  ${
    escapeMarkup(profile.flavor,)
  }  ${acknowledgement}  ${availability}`;
}

export function formatSettingsProfile(profile: HarnessSettingsView["profiles"][number],): string {
  const ack = profile.tosGrayzoneAcknowledged ? "{green-fg}ack{/green-fg}" : "{red-fg}pending{/red-fg}";
  return `${escapeMarkup(profile.name,)}  ${escapeMarkup(profile.flavor,)}  ToS ${ack}  ${
    escapeMarkup(profile.noteKey,)
  }`;
}

/**
 * Format one level of a run's sandbox listing. Names and paths are escaped;
 * file contents are never fetched by this surface.
 * @param files - the decoded listing
 * @returns blessed markup lines for the files pane
 */
export function formatRunFiles(files: SandboxFiles,): string {
  return [
    `{bold}Run files{/bold} /${escapeMarkup(files.path,)}`,
    ...files.entries.map((entry,) =>
      `${entry.type === "dir" ? "/" : " "} ${escapeMarkup(entry.name,)}  ${
        entry.type === "file" ? `${entry.size}b` : "dir"
      }`
    ),
  ].join("\n",);
}
