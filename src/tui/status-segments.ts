// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Status-bar text helpers (pi-tui): first-paint status lines, the harness
 * attention badge, priority packing of status segments, and the config-file
 * probe rows shown by diagnostics. Extracted from `app.ts` so the shell file
 * stays within its size budget; `app.ts` re-exports the public names.
 */

import fs from "node:fs";
import path from "node:path";
import {
  CONFIG_FILES,
  DEFAULT_CONFIG_FILES,
  DOMAIN_CONFIG_EXTENSIONS,
  DOMAINS,
  LOCAL_CONFIG_FILES,
} from "../config/load/constants";
import { domainConfigsDir, explicitConfigFile, findConfigFile, firstExisting, } from "../config/load/fs";
import { findMainRepoRoot, } from "../utils/git-worktree";
import { tuiT, } from "./i18n";
import { LOCAL_SERVER_STARTING, } from "./local-server";
import { escapeMarkup, } from "./markup";
import { truncateToWidth, visibleWidth, } from "./pi";

/** First-paint status lines; each fits an 80-column terminal. */
export const NOT_SIGNED_IN_STATUS = tuiT("tui.notSignedIn",);
export const SERVER_UNREACHABLE_STATUS = tuiT("tui.serverUnreachable",);
export const NO_PROVIDERS_STATUS = tuiT("tui.noProviders",);
export const SERVER_STARTING_STATUS = `${LOCAL_SERVER_STARTING} — F5: retry`;
/**
 * Format the compact harness attention badge for the status line.
 * Undefined counts mean "unknown" (fetch failed) and are omitted; a known zero
 * contributes nothing. Returns "" when there is nothing to report.
 * @param counts - pending permissions / queued turns / pending escalations
 * @returns compact badge like `H:!perm q2 esc1`, or ""
 */
export function formatHarnessAttention(
  counts: { permissions: number | undefined; queued: number | undefined; escalations: number | undefined },
): string {
  const parts: string[] = [];
  if ((counts.permissions ?? 0) > 0) { parts.push(`!perm${counts.permissions}`,); }
  if ((counts.queued ?? 0) > 0) { parts.push(`q${counts.queued}`,); }
  if ((counts.escalations ?? 0) > 0) { parts.push(`esc${counts.escalations}`,); }
  return parts.length > 0 ? `H:${parts.join(" ",)}` : "";
}

/** One status-bar segment with its keep-first priority (higher wins). */
export interface StatusSegment {
  text: string;
  priority: number;
}

/**
 * Pack status segments into `width` columns: keep the original order, drop the
 * lowest-priority segment (latest on ties) until the line fits, and truncate
 * only when even the sole survivor is too wide.
 * @param segments - segment texts (already markup-escaped) with priorities
 * @param width - terminal width in columns
 * @returns the packed status line, never wider than `width`
 */
export function packStatusSegments(segments: readonly StatusSegment[], width: number,): string {
  const kept = segments.filter((segment,) => segment.text.length > 0)
    .map((segment, index,) => ({ priority: segment.priority, text: segment.text, index, }));

  const joined = (): string => kept.map((segment,) => segment.text).join("",);
  while (kept.length > 1 && visibleWidth(joined(),) > width) {
    let drop = 0;
    for (let i = 1; i < kept.length; i++) {
      const candidate = kept[i]!;
      const current = kept[drop]!;
      if (
        candidate.priority < current.priority ||
        (candidate.priority === current.priority && candidate.index > current.index)
      ) {
        drop = i;
      }
    }

    kept.splice(drop, 1,);
  }

  const line = joined();
  return visibleWidth(line,) > width ? truncateToWidth(line, Math.max(0, width,),) : line;
}

/**
 * Assemble the shell status line and pack it into `width` columns. Leading
 * separators appear only once a segment exists; packing drops generation,
 * then harness, then health before the API base segment.
 * @param msg - transient status message (chat id, toggle state, hint)
 * @param healthSegment - provider-health segment, empty until known
 * @param harnessSegment - harness-attention segment, empty when idle
 * @param generationSegment - generation segment, empty until known
 * @param apiBase - API base URL shown at the end of the bar
 * @param width - terminal width in columns
 * @returns the packed status line
 */
export function buildStatusLine(
  msg: string,
  healthSegment: string,
  harnessSegment: string,
  generationSegment: string,
  apiBase: string,
  width: number,
): string {
  const segment = (text: string, priority: number,): StatusSegment => ({ priority, text, });
  return packStatusSegments([
    segment(` Loop Lore  |  ${escapeMarkup(msg,)}`, 100,),
    ...(healthSegment ? [segment(`  |  ${healthSegment}`, 60,),] : []),
    ...(harnessSegment ? [segment(`  |  ${harnessSegment}`, 50,),] : []),
    ...(generationSegment ? [segment(`  |  ${generationSegment}`, 40,),] : []),
    segment(`  |  ${escapeMarkup(apiBase,)} `, 90,),
  ], width,);
}

/** Provider health known at first paint, before any fetch resolves. */
export type FirstRunHealth = "pending" | "starting" | "unreachable" | "no-providers" | "ready";
const READY_STATUS = tuiT("tui.ready",);

/**
 * Choose one status line: startup wins, then a missing token, then the first
 * health verdict that says what the operator can fix.
 * @param signedIn - whether a stored or configured token exists at boot
 * @param health - provider reachability as known so far
 * @returns the status line
 */
export function firstRunStatus(signedIn: boolean, health: FirstRunHealth,): string {
  if (health === "starting") { return SERVER_STARTING_STATUS; }
  if (!signedIn) { return NOT_SIGNED_IN_STATUS; }
  if (health === "unreachable") { return SERVER_UNREACHABLE_STATUS; }
  if (health === "no-providers") { return NO_PROVIDERS_STATUS; }
  return READY_STATUS;
}

/** Config candidates the loader resolves, as diagnostics rows (paths/status only). */
export function probeConfigFiles(cwd: string,): { label: string; path: string; exists: boolean }[] {
  const files: { label: string; path: string; exists: boolean }[] = [];
  const add = (label: string, filePath: string,): void => {
    files.push({ label, path: filePath, exists: fs.existsSync(filePath,), },);
  };

  let explicit: { path: string } | null = null;
  try {
    explicit = explicitConfigFile(cwd,);
  } catch { /* invalid explicit path surfaces as config error */ }

  if (explicit) {
    add("explicit LOOP_LORE_CONFIG", explicit.path,);
  } else {
    const main = findConfigFile(cwd,);
    add("project config", main?.path ?? path.join(cwd, CONFIG_FILES[0] ?? "config.yaml",),);
  }

  const defaults = findConfigFile(cwd, DEFAULT_CONFIG_FILES,);
  if (defaults) { add("project default config", defaults.path,); }

  const local = findConfigFile(cwd, LOCAL_CONFIG_FILES,);
  add("project local config", local?.path ?? path.join(cwd, LOCAL_CONFIG_FILES[0] ?? "config.local.yaml",),);

  const mainRoot = findMainRepoRoot(cwd,);
  const envCandidates = [
    path.join(cwd, "env.yaml",),
    path.join(cwd, "configs", "env.yaml",),
    path.join(cwd, "env.toml",),
    path.join(cwd, "configs", "env.toml",),
  ];

  if (mainRoot && mainRoot !== cwd) {
    envCandidates.push(
      path.join(mainRoot, "env.yaml",),
      path.join(mainRoot, "configs", "env.yaml",),
      path.join(mainRoot, "env.toml",),
      path.join(mainRoot, "configs", "env.toml",),
    );
  }

  add("env config", firstExisting(envCandidates,) ?? envCandidates[0] ?? path.join(cwd, "env.yaml",),);

  const domainDirs = explicit
    ? [domainConfigsDir(cwd, explicit.path,),]
    : mainRoot && mainRoot !== cwd
    ? [path.join(mainRoot, "configs",), path.join(cwd, "configs",),]
    : [path.join(cwd, "configs",),];

  for (const dir of domainDirs) {
    for (const domain of DOMAINS) {
      for (const ext of DOMAIN_CONFIG_EXTENSIONS) {
        const domainPath = path.join(dir, `config.${domain}${ext}`,);
        if (fs.existsSync(domainPath,)) {
          add(`domain config (${domain})`, domainPath,);
          break;
        }
      }
    }
  }

  return files;
}
