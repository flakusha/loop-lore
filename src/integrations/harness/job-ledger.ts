// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Receipt-style job-ledger carriage at dispatch (TASK-harness-receipt-job-ledger-at-dispatch).
 *
 * The reader is an injected seam: dispatch snapshots it ONCE per turn and
 * renders a bounded, sanitized `<harness-job-ledger>` section. The default
 * reader wraps the existing scoped harness recall: memories tagged with
 * the `job` keyword (written through the scoped `memory_remember` tool)
 * so the section never duplicates `<prior-harness-runs>`, which carries the
 * untagged run summaries from the same store.
 *
 * Rebase wiring: when the sibling DB writer (`recordHarnessRun` /
 * `recordHarnessCall`, `run-log-db.ts`, migration 040 join keys) lands,
 * swap `createRecallJobLedgerReader` for a `harness_runs` query keyed on
 * `actor_id`/`chat_id` at this same seam; no dispatch change needed.
 * Structured job state/mutation stays with the writer ticket; this module
 * is read-only carriage.
 */
import type { Kysely, } from "kysely";
import { wrapSection, } from "../../assistant/xml-utils";
import type { DB, } from "../../db/schema";
import { sanitizeToolOutput, } from "../../generation/generate-route/tool-execution";
import { recallHarnessMemories, } from "../../memory/harness-recall";

/** Principal/thread scope a ledger read is confined to. */
export interface HarnessJobLedgerScope {
  /** Harness actor the rows belong to. */
  actorId: string;
  /** Chat (thread) the rows belong to. */
  chatId: string;
}

/** One open-job row. `actorId`/`chatId` are optional scope stamps the builder re-checks. */
export interface HarnessJobLedgerRow {
  /** Job id. */
  id: string;
  /** Job state as the reader reports it (blank renders as `open`). */
  state: string;
  /** Agent-authored note; sanitized before it reaches a prompt. */
  note: string;
  /** Owning actor when the reader stamps scope; mismatches are dropped. */
  actorId?: string;
  /** Owning chat when the reader stamps scope; mismatches are dropped. */
  chatId?: string;
}

/** Injected ledger read: returns the scope open rows, newest first. */
export type HarnessJobLedgerReader = (scope: HarnessJobLedgerScope,) => Promise<readonly HarnessJobLedgerRow[]>;

/** Max job rows rendered into one prompt. */
export const MAX_HARNESS_JOB_ROWS = 10;

/** Max chars of rendered ledger lines in one prompt. */
export const MAX_HARNESS_JOB_CHARS = 1200;

/** Keyword tagging a harness memory as a job-ledger row (default reader convention). */
export const HARNESS_JOB_KEYWORD = "job";

/**
 * Default reader over the existing recall seam: harness memories for this
 * actor+chat tagged `job`, mapped to open rows. The builder owns fail-open.
 * @param db - database
 * @returns the recall-backed reader
 */
export function createRecallJobLedgerReader(db: Kysely<DB>,): HarnessJobLedgerReader {
  return async (scope,) => {
    const memories = await recallHarnessMemories(db, scope.actorId, scope.chatId, 20,);
    return memories
      .filter((m,) => m.keywords.includes(HARNESS_JOB_KEYWORD,))
      .map((m,) => ({
        id: m.id,
        state: "open",
        note: m.content,
        actorId: scope.actorId,
        chatId: scope.chatId,
      }));
  };
}

/**
 * Snapshot the reader once and render its section. Fail-open: a throwing
 * reader (or an empty/fully-filtered result) yields an empty string; the
 * turn runs without a ledger section. Rows stamped for another
 * principal/thread are dropped here even if a reader returned them.
 * @param reader - injected job-ledger read
 * @param scope - the dispatch actor+chat scope
 * @returns the `<harness-job-ledger>` section, or empty when absent
 */
export async function buildHarnessJobLedgerSection(
  reader: HarnessJobLedgerReader,
  scope: HarnessJobLedgerScope,
): Promise<string> {
  let rows: readonly HarnessJobLedgerRow[];
  try {
    rows = [...await reader(scope,),];
  } catch {
    return "";
  }

  const lines: string[] = [];
  let used = 0;
  for (const row of rows) {
    if (lines.length >= MAX_HARNESS_JOB_ROWS || used >= MAX_HARNESS_JOB_CHARS) { break; }
    if (row.actorId !== undefined && row.actorId !== scope.actorId) { continue; }
    if (row.chatId !== undefined && row.chatId !== scope.chatId) { continue; }
    const id = sanitizeToolOutput(row.id,).replace(/\s+/g, " ",).trim();
    const note = sanitizeToolOutput(row.note,).replace(/\s+/g, " ",).trim();
    if (id === "" || note === "") { continue; }
    const state = sanitizeToolOutput(row.state,).replace(/\s+/g, " ",).trim() || "open";
    const line = `- [${state}] ${id}: ${note}`.slice(0, MAX_HARNESS_JOB_CHARS - used,);
    lines.push(line,);
    used += line.length + 1;
  }

  if (lines.length === 0) { return ""; }
  return wrapSection("harness-job-ledger", lines.join("\n",),);
}
