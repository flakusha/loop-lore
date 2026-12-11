// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";

/** */
export interface HandlerOpts {
  database: Kysely<DB>;
  /** Injectable export runner — defaults to the real jobs-module pipeline. */
  processExport?: typeof import("./jobs").processExport;
  /** Poll interval for the SSE progress loop — defaults to 100 ms. */
  pollMs?: number;
}

/** */
export interface ExportJob {
  id: string;
  userId: string;
  status: "queued" | "processing" | "completed" | "failed";
  progress: number;
  total: number;
  currentStep: string;
  zipBuffer?: Buffer;
  error?: string;
  createdAt: Date;
  completedAt?: Date;
}
