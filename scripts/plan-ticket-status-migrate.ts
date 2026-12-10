// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * One-shot, idempotent migration of `**Status:**` header values to the
 * canonical tokens (the set `scripts/check-status-vocab.ts` enforces).
 *
 * Only unambiguous spellings are rewritten (see SPELLINGS); a trailing
 * "(...)" annotation is moved to a `## Notes` bullet instead of being
 * dropped. Anything else is reported as "needs owner" and left untouched.
 *
 * Usage:
 *   bun run scripts/plan-ticket-status-migrate.ts           # rewrite in place
 *   bun run scripts/plan-ticket-status-migrate.ts --check   # report only
 */

import { readdirSync, readFileSync, writeFileSync, } from "node:fs";
import { join, } from "node:path";
import { scanHeaderStatusLines, STATUS_ENUM, } from "../node_modules/giwt/src/plan/status-vocab";
/**
 * Legacy spellings with exactly one sensible meaning, keyed lower-cased with
 * leading emoji/symbol decoration removed. Deliberately absent: `open`,
 * `draft`, `partial`, `superseded`, `not-yet-implemented`, `held` and alike —
 * their target depends on the ticket, so they need an owner.
 */
const SPELLINGS: Record<string, string> = {
  done: "Done",
  resolved: "Done",
  finished: "Done",
  shipped: "Done",
  landed: "Done",
  implemented: "Done",
  fixed: "Done",
  complete: "Done",
  completed: "Done",
  closed: "Done",
  "in-progress": "In Progress",
  "in progress": "In Progress",
  "blocked": "Blocked",
  "postponed": "Postponed",
  "deferred": "Postponed",
  "wontfix": "Wontfix",
  "rejected": "Wontfix",
  "cancelled": "Wontfix",
  "not started": "Not Started",
};

const LEADING_EMOJI_RE = /^[\s\p{Extended_Pictographic}\p{Symbol}]+/u;
const NOTES_HEADING_RE = /^## Notes\s*$/;
const SECTION_HEADING_RE = /^## /;
const NOTE_PREFIX = "Status note (migrated from the **Status:** line): ";

export interface StatusRow {
  /** 0-based line index. */
  line: number;
  /** Line text. */
  text: string;
  /** Raw value span. */
  value: string;
}

export interface StatusMigration {
  line: number;
  before: string;
  after: string;
}

export interface MigrateResult {
  text: string;
  migrations: StatusMigration[];
  /** Raw values left untouched — an owner must pick the token. */
  needsOwner: string[];
}

/** Split a trailing balanced "(...)" group off `s`; null when there is none. */
export function splitAnnotation(s: string,): [core: string, note: string,] | null {
  if (!s.endsWith(")",) || s.length < 3) { return null; }
  let depth = 0;
  for (let i = s.length - 1; i >= 0; i--) {
    const c = s[i];
    if (c === ")") { depth++; }
    else if (c === "(") {
      depth--;
      if (depth === 0) {
        const core = s.slice(0, i,).trimEnd();
        if (core === "") { return null; }
        return [core, s.slice(i + 1, -1,).trim(),];
      }
    }
  }
  return null;
}

/** Append one bullet to the `## Notes` section, creating it at the end if absent. */
export function appendStatusNote(text: string, note: string,): string {
  const bullet = `- ${NOTE_PREFIX}${note}`;
  const lines = text.split("\n",);
  const heading = lines.findIndex((l,) => NOTES_HEADING_RE.test(l,));
  if (heading === -1) {
    const body = text.endsWith("\n",) ? text.slice(0, -1,) : text;
    return `${body}\n\n## Notes\n\n${bullet}\n`;
  }
  let end = heading + 1;
  while (end < lines.length && !SECTION_HEADING_RE.test(lines[end]!,)) { end++; }
  while (end > heading + 1 && lines[end - 1]!.trim() === "") { end--; }
  lines.splice(end, 0, bullet,);
  return lines.join("\n",);
}

/** Rewrite every header Status row of one document — pure, tested. */
export function migrateStatusRows(text: string, rows: readonly StatusRow[],): MigrateResult {
  const lines = text.split("\n",);
  const migrations: StatusMigration[] = [];
  const needsOwner: string[] = [];
  const notes: string[] = [];
  for (const { line, text: rowText, value, } of rows) {
    const raw = value.trim();
    if (STATUS_ENUM.includes(raw,)) { continue; }
    const split = splitAnnotation(raw,);
    const core = split === null ? raw : split[0];
    const key = core.toLowerCase().replace(LEADING_EMOJI_RE, "",).trim();
    const token = SPELLINGS[key] ?? STATUS_ENUM.find((s,) => s.toLowerCase() === key);
    const start = rowText.indexOf(raw,);
    if (token === undefined || start === -1) {
      needsOwner.push(raw,);
      continue;
    }
    lines[line] = `${rowText.slice(0, start,)}${token}${rowText.slice(start + raw.length,)}`;
    migrations.push({ line: line + 1, before: raw, after: token, },);
    if (split !== null) { notes.push(split[1].replace(/^Status Note:\s*/i, "",),); }
  }
  let out = lines.join("\n",);
  for (const note of notes) { out = appendStatusNote(out, note,); }
  return { text: out, migrations, needsOwner, };
}

function migrateFile(path: string, check: boolean,): { changed: number; needsOwner: string[] } {
  const text = readFileSync(path, "utf8",);
  const result = migrateStatusRows(text, scanHeaderStatusLines(path,),);
  if (result.text !== text && !check) { writeFileSync(path, result.text,); }
  return { changed: result.migrations.length, needsOwner: result.needsOwner, };
}

function main(): void {
  const check = process.argv.includes("--check",);
  const planDir = join(import.meta.dir, "..", ".plan",);
  let changed = 0;
  const needsOwner: string[] = [];
  for (const sub of ["tickets", "epics",]) {
    const dir = join(planDir, sub,);
    for (const f of readdirSync(dir,).filter((n,) => n.endsWith(".md",)).sort()) {
      const r = migrateFile(join(dir, f,), check,);
      changed += r.changed;
      for (const value of r.needsOwner) { needsOwner.push(`${sub}/${f}: ${value}`,); }
    }
  }
  console.log(`${check ? "would migrate" : "migrated"}: ${changed} status line(s)`,);
  for (const entry of needsOwner) { console.log(`needs owner: ${entry}`,); }
  process.exit(needsOwner.length === 0 ? 0 : 1,);
}

if (import.meta.main) {
  main();
}
