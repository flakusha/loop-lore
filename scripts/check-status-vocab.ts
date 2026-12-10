// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Status-vocab gate: every `**Status:**` header value in `.plan/tickets` and
 * `.plan/epics` is exactly one of the canonical tokens.
 *
 * Stricter than `giwt plan validate status-vocab`, which also accepts a
 * resolvable core followed by a trailing "(...)" annotation. This gate wants
 * the bare token — annotations belong under `## Notes` — so downstream
 * consumers never parse prose.
 *
 * Scope is the header region giwt reads (first 30 lines, fenced code blocks
 * skipped). A second, contradictory `**Status:**` further down a body is a
 * ticket-owner question, not a vocabulary violation.
 *
 * Usage:
 *   bun run scripts/check-status-vocab.ts   # exit 1 on any non-canonical value
 */

import { existsSync, readdirSync, } from "node:fs";
import { join, } from "node:path";
import { scanHeaderStatusLines, STATUS_ENUM, } from "../node_modules/giwt/src/plan/status-vocab";

const PLAN_SUBDIRS = ["tickets", "epics",] as const;

export interface StatusOffence {
  /** Path relative to the plan dir, e.g. `tickets/TASK-x.md`. */
  file: string;
  /** 1-based line number. */
  line: number;
  value: string;
}

/** Header rows whose value is not exactly a canonical token — pure. */
export function strictStatusOffences(
  file: string,
  rows: readonly { line: number; value: string }[],
): StatusOffence[] {
  const out: StatusOffence[] = [];
  for (const { line, value, } of rows) {
    if (!STATUS_ENUM.includes(value,)) {
      out.push({ file, line: line + 1, value, },);
    }
  }
  return out;
}

/** Scan every `.md` in the given plan sub-directories. */
export function scanPlanStatuses(
  planDir: string,
  subdirs: readonly string[] = PLAN_SUBDIRS,
): StatusOffence[] {
  const out: StatusOffence[] = [];
  for (const sub of subdirs) {
    const dir = join(planDir, sub,);
    if (!existsSync(dir,)) { continue; }
    for (const f of readdirSync(dir,).filter((n,) => n.endsWith(".md",)).sort()) {
      out.push(...strictStatusOffences(`${sub}/${f}`, scanHeaderStatusLines(join(dir, f,),),),);
    }
  }
  return out;
}

/** Report lines and exit code for a scan — pure, tested. */
export function statusVocabVerdict(offences: readonly StatusOffence[],): {
  lines: string[];
  exitCode: number;
} {
  const lines = offences.map(
    (o,) => `${o.file}:${o.line}: status "${o.value}" is not one of: ${STATUS_ENUM.join(" | ",)}`,
  );
  lines.push(
    offences.length === 0
      ? `status-vocab OK (${STATUS_ENUM.join(" | ",)})`
      : `status-vocab FAIL: ${offences.length} non-canonical status value(s)`,
  );
  return { lines, exitCode: offences.length === 0 ? 0 : 1, };
}

function main(): void {
  const verdict = statusVocabVerdict(scanPlanStatuses(join(import.meta.dir, "..", ".plan",),),);
  for (const line of verdict.lines) { console.log(line,); }
  process.exit(verdict.exitCode,);
}

if (import.meta.main) {
  main();
}
