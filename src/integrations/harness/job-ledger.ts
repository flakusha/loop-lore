// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Receipt-style job-ledger carriage at dispatch (TASK-harness-receipt-job-ledger-at-dispatch).
 *
 * The reader is an injected seam: dispatch snapshots it ONCE per turn and
 * renders a bounded, sanitized `<harness-job-ledger>` section. The default
 * reader queries the `harness_runs` DB mirror (written by `recordHarnessRun`
 * in `run-log-db.ts`, migration 040 join keys), scoped by `actor_id`/`chat_id`
 * in SQL WHERE, newest first. This replaced the earlier recall-backed reader
 * so the section does not duplicate `<prior-harness-runs>`, which carries the
 * untagged run summaries from the recall store.
 * This module is read-only carriage; agent mutation rides the scoped
 * `job_update` tool (`job-tools.ts`), which updates own-scope rows through
 * the writer (`updateHarnessRunJobState` in `run-log-db.ts`).
 */
import type { Kysely, } from "kysely";
import { wrapSection, } from "../../assistant/xml-utils";
import type { DB, } from "../../db/schema";
import { sanitizeToolOutput, } from "../../generation/generate-route/tool-execution";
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

/**
 * Default reader over the `harness_runs` DB mirror: this actor+chat runs,
 * newest first, capped at the row limit. `state` is the `status` column
 * (the writer result); `note` is the `task` summary, falling back to
 * `error` then `task_type`. The builder owns fail-open and sanitization.
 * @param db - database
 * @returns the harness_runs-backed reader
 */
export function createHarnessRunsJobLedgerReader(db: Kysely<DB>,): HarnessJobLedgerReader {
  return async (scope,) => {
    const rows = await db
      .selectFrom("harness_runs",)
      .select(["id", "status", "task", "task_type", "error", "actor_id", "chat_id",],)
      .where("actor_id", "=", scope.actorId,)
      .where("chat_id", "=", scope.chatId,)
      .orderBy("started_at", "desc",)
      .orderBy("id", "desc",)
      .limit(MAX_HARNESS_JOB_ROWS,)
      .execute();

    return rows.map((r,) => ({
      id: r.id,
      state: r.status,
      note: r.task || r.error || r.task_type,
      actorId: r.actor_id ?? undefined,
      chatId: r.chat_id ?? undefined,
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
