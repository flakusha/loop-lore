// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 400

/**
 * Post-hoc grading observations: a read-only projection over existing rows.
 *
 * No table is written. Every field is an id, a structured status, a metric or
 * a count — prompt/content/error prose is never copied into an observation.
 * Cross-source joins use real ids only; a keyed join is `exact`, a heuristic
 * match is `weak`, and no match is `unknown` (never a fabricated id or a
 * zero-filled metric).
 */
import type { Kysely, } from "kysely";
import fs from "node:fs";
import type { DB, } from "../db/schema";
import type { HarnessRunRecord, } from "../harness/types";
import { deserializeRun, } from "../harness/types";
import { jsonParseOr, } from "../utils";

/** Confidence of the cross-source links in one observation. */
export type JoinConfidence = "exact" | "weak" | "unknown";

/** Ids of the real rows an observation was joined to. Never synthesized. */
export interface ObservationEvidence {
  messageId?: string;
  attemptId?: string;
  queueTurnId?: string;
  harnessRunId?: string;
  harnessCallId?: string;
  telemetryEventId?: string;
  execRunId?: string;
}

/** One normalized, non-content observation. */
export interface GradingObservation {
  source:
    | "messages"
    | "generation_attempts"
    | "harness_queue_turns"
    | "harness_runs"
    | "harness_calls"
    | "telemetry_events"
    | "exec_log";
  sourceId: string;
  surface: "chat" | "generation" | "harness" | "telemetry";
  provider: string | null;
  model: string | null;
  outcome: string | null;
  errorCategory: string | null;
  tokensIn: number | null;
  tokensOut: number | null;
  latencyMs: number | null;
  costUsd: number | null;
  cachedInputTokens: number | null;
  join_confidence: JoinConfidence;
  evidence_refs: ObservationEvidence;
}

/** Bounded reads: grading is a post-hoc pass, never a full transcript dump. */
const DB_SCAN_CAP = 2000;
const LOG_SCAN_CAP = 500;

/** Inputs for {@link buildGradingObservations}. */
export interface ObservationOptions {
  db: Kysely<DB>;
  /** Exec-log JSONL path; absent means the file source contributes nothing. */
  execLogPath?: string;
}

/** Structured telemetry payload fields; all other event data is discarded. */
interface CompletionData {
  model?: unknown;
  provider?: unknown;
  cachedInputTokens?: unknown;
}

function confidence(linked: boolean, weak: boolean,): JoinConfidence {
  if (!linked) { return "unknown"; }
  return weak ? "weak" : "exact";
}

/**
 * Build observations from the seeded sources. Never throws on a bad log line;
 * malformed or missing evidence stays unknown.
 * @param options - owned DB and optional exec-log path
 * @returns one observation per source row, ordered by source then id
 */
export async function buildGradingObservations(
  options: ObservationOptions,
): Promise<GradingObservation[]> {
  const { db, } = options;
  const messages = await db
    .selectFrom("messages",)
    .select([
      "id",
      "chat_id",
      "parent_id",
      "provider",
      "model_id",
      "idempotency_key",
      "token_count_prompt",
      "token_count_completion",
      "generation_time_ms",
      "token_cost",
      "created_at",
    ],)
    .where("visibility", "=", "visible",)
    .where("status", "=", "confirmed",)
    .where("role", "=", "assistant",)
    .orderBy("created_at", "desc",)
    .limit(DB_SCAN_CAP,)
    .execute();

  const attempts = await db
    .selectFrom("generation_attempts",)
    .select([
      "id",
      "chat_id",
      "parent_message_id",
      "idempotency_key",
      "provider",
      "model_id",
      "status",
      "prompt_tokens",
      "completion_tokens",
      "generation_time_ms",
      "started_at",
    ],)
    .orderBy("started_at", "desc",)
    .limit(DB_SCAN_CAP,)
    .execute();

  const turns = await db
    .selectFrom("harness_queue_turns",)
    .select([
      "id",
      "chat_id",
      "turn_key",
      "result_message_id",
      "profile",
      "requested_model",
      "status",
      "error_code",
      "created_at",
    ],)
    .orderBy("created_at", "desc",)
    .limit(DB_SCAN_CAP,)
    .execute();

  const runs = await db
    .selectFrom("harness_runs",)
    .select([
      "id",
      "turn_id",
      "model",
      "status",
      "error_category",
      "tokens_in",
      "tokens_out",
      "latency_ms",
      "cost_usd",
      "started_at",
    ],)
    .orderBy("started_at", "desc",)
    .limit(DB_SCAN_CAP,)
    .execute();

  const calls = await db
    .selectFrom("harness_calls",)
    .select([
      "id",
      "run_id",
      "turn_id",
      "model",
      "status",
      "error_category",
      "tokens_in",
      "tokens_out",
      "latency_ms",
      "cost_usd",
      "started_at",
    ],)
    .orderBy("started_at", "desc",)
    .limit(DB_SCAN_CAP,)
    .execute();

  const events = await db
    .selectFrom("telemetry_events",)
    .select(["id", "chat_id", "event_type", "event_data", "created_at",],)
    .where("source", "=", "server",)
    .where("event_type", "in", ["generation.completed", "generation.failed",],)
    .orderBy("created_at", "desc",)
    .limit(DB_SCAN_CAP,)
    .execute();

  const messageById = new Map(messages.map((m,) => [m.id, m,]),);
  const byKey = new Map(
    messages.filter((m,) => m.idempotency_key !== null).map((m,) => [
      `${m.chat_id}\u0000${m.parent_id ?? ""}\u0000${m.idempotency_key}`,
      m.id,
    ]),
  );

  const byOrder = new Map<string, string>();
  const byChatModel = new Map<string, string>();
  for (const m of messages) {
    const key = `${m.chat_id}\u0000${m.parent_id ?? ""}\u0000${m.provider ?? ""}\u0000${m.model_id ?? ""}`;
    if (!byOrder.has(key,)) { byOrder.set(key, m.id,); }
    const chatModel = `${m.chat_id}\u0000${m.provider ?? ""}\u0000${m.model_id ?? ""}`;
    if (!byChatModel.has(chatModel,)) { byChatModel.set(chatModel, m.id,); }
  }

  const attemptByMessage = new Map<string, { id: string; weak: boolean }>();
  for (const a of attempts) {
    const exact = byKey.get(`${a.chat_id}\u0000${a.parent_message_id}\u0000${a.idempotency_key}`,);
    const id = exact ?? byOrder.get(
      `${a.chat_id}\u0000${a.parent_message_id}\u0000${a.provider ?? ""}\u0000${a.model_id ?? ""}`,
    );

    if (id !== undefined && !attemptByMessage.has(id,)) {
      attemptByMessage.set(id, { id: a.id, weak: exact === undefined, },);
    }
  }

  const runById = new Map(runs.map((r,) => [r.id, r,]),);
  const runByTurn = new Map(runs.filter((r,) => r.turn_id !== null).map((r,) => [r.turn_id!, r,]),);
  const callsByRun = new Map<string, string>();
  for (const c of calls) {
    if (!callsByRun.has(c.run_id,)) { callsByRun.set(c.run_id, c.id,); }
  }

  const exec = readExecLog(options.execLogPath,);
  const execByRun = new Map<string, string>();
  const execByTurn = new Map<string, string>();
  for (const record of exec) {
    if (!execByRun.has(record.runId,)) { execByRun.set(record.runId, record.runId,); }
    if (record.turnId !== null && !execByTurn.has(record.turnId,)) {
      execByTurn.set(record.turnId, record.runId,);
    }
  }

  const out: GradingObservation[] = [];
  for (const m of messages) {
    const joined = attemptByMessage.get(m.id,);
    const evidence_refs: ObservationEvidence = joined ? { attemptId: joined.id, } : {};
    out.push({
      source: "messages",
      sourceId: m.id,
      surface: "chat",
      provider: m.provider,
      model: m.model_id,
      outcome: null,
      errorCategory: null,
      tokensIn: m.token_count_prompt,
      tokensOut: m.token_count_completion,
      latencyMs: m.generation_time_ms,
      costUsd: m.token_cost,
      cachedInputTokens: null,
      join_confidence: confidence(joined !== undefined, joined?.weak ?? false,),
      evidence_refs,
    },);
  }

  for (const a of attempts) {
    const exact = byKey.get(`${a.chat_id}\u0000${a.parent_message_id}\u0000${a.idempotency_key}`,);
    const messageId = exact ?? byOrder.get(
      `${a.chat_id}\u0000${a.parent_message_id}\u0000${a.provider ?? ""}\u0000${a.model_id ?? ""}`,
    );

    const evidence_refs: ObservationEvidence = messageId ? { messageId, } : {};
    out.push({
      source: "generation_attempts",
      sourceId: a.id,
      surface: "generation",
      provider: a.provider,
      model: a.model_id,
      outcome: a.status,
      errorCategory: null,
      tokensIn: a.prompt_tokens,
      tokensOut: a.completion_tokens,
      latencyMs: a.generation_time_ms,
      costUsd: null,
      cachedInputTokens: null,
      join_confidence: confidence(messageId !== undefined, exact === undefined,),
      evidence_refs,
    },);
  }

  for (const t of turns) {
    const messageId = t.result_message_id !== null && messageById.has(t.result_message_id,)
      ? t.result_message_id
      : undefined;

    const run = t.turn_key !== null ? runByTurn.get(t.turn_key,) : undefined;
    const execId = t.turn_key !== null ? execByTurn.get(t.turn_key,) : undefined;
    const evidence_refs: ObservationEvidence = {
      ...(messageId ? { messageId, } : {}),
      ...(run ? { harnessRunId: run.id, } : {}),
      ...(execId ? { execRunId: execId, } : {}),
    };

    out.push({
      source: "harness_queue_turns",
      sourceId: t.id,
      surface: "harness",
      provider: t.profile,
      model: t.requested_model,
      outcome: t.status,
      errorCategory: t.error_code,
      tokensIn: null,
      tokensOut: null,
      latencyMs: null,
      costUsd: null,
      cachedInputTokens: null,
      join_confidence: confidence(
        messageId !== undefined || run !== undefined,
        execId !== undefined && messageId === undefined && run === undefined,
      ),
      evidence_refs,
    },);
  }

  for (const r of runs) {
    const callId = callsByRun.get(r.id,);
    const execId = execByRun.get(r.id,) ?? (r.turn_id !== null ? execByTurn.get(r.turn_id,) : undefined);
    const evidence_refs: ObservationEvidence = {
      ...(callId ? { harnessCallId: callId, } : {}),
      ...(execId ? { execRunId: execId, } : {}),
    };

    out.push({
      source: "harness_runs",
      sourceId: r.id,
      surface: "harness",
      provider: null,
      model: r.model,
      outcome: r.status,
      errorCategory: r.error_category,
      tokensIn: r.tokens_in,
      tokensOut: r.tokens_out,
      latencyMs: r.latency_ms,
      costUsd: r.cost_usd,
      cachedInputTokens: null,
      join_confidence: confidence(
        callId !== undefined || execId !== undefined,
        execId !== undefined && callId === undefined,
      ),
      evidence_refs,
    },);
  }

  for (const c of calls) {
    const run = runById.get(c.run_id,);
    const execId = execByRun.get(c.run_id,) ??
      (c.turn_id !== null ? execByTurn.get(c.turn_id,) : undefined);

    const evidence_refs: ObservationEvidence = {
      harnessRunId: c.run_id,
      ...(execId ? { execRunId: execId, } : {}),
    };

    out.push({
      source: "harness_calls",
      sourceId: c.id,
      surface: "harness",
      provider: null,
      model: c.model,
      outcome: c.status,
      errorCategory: c.error_category,
      tokensIn: c.tokens_in,
      tokensOut: c.tokens_out,
      latencyMs: c.latency_ms,
      costUsd: c.cost_usd,
      cachedInputTokens: null,
      join_confidence: confidence(true, run === undefined,),
      evidence_refs,
    },);
  }

  for (const e of events) {
    const data = jsonParseOr<CompletionData>(e.event_data, {},);
    const model = typeof data.model === "string" && data.model.length > 0 ? data.model : null;
    const provider = typeof data.provider === "string" && data.provider.length > 0 ? data.provider : null;
    const messageId = e.chat_id === null ? undefined : byChatModel.get(
      `${e.chat_id}\u0000${provider ?? ""}\u0000${model ?? ""}`,
    );

    const evidence_refs: ObservationEvidence = {
      telemetryEventId: e.id,
      ...(messageId ? { messageId, } : {}),
    };

    const cached = data.cachedInputTokens;
    out.push({
      source: "telemetry_events",
      sourceId: e.id,
      surface: "telemetry",
      provider,
      model,
      outcome: e.event_type,
      errorCategory: null,
      tokensIn: null,
      tokensOut: null,
      latencyMs: null,
      costUsd: null,
      cachedInputTokens: typeof cached === "number" && Number.isFinite(cached,) ? cached : null,
      join_confidence: confidence(messageId !== undefined, messageId !== undefined,),
      evidence_refs,
    },);
  }

  for (const record of exec) {
    const run = runById.get(record.runId,);
    const turn = record.turnId !== null ? runByTurn.get(record.turnId,) : undefined;
    const evidence_refs: ObservationEvidence = {
      execRunId: record.runId,
      ...(run ? { harnessRunId: run.id, } : {}),
    };

    out.push({
      source: "exec_log",
      sourceId: record.runId,
      surface: "harness",
      provider: record.profile ?? null,
      model: record.model,
      outcome: record.result,
      errorCategory: null,
      tokensIn: record.tokensIn,
      tokensOut: record.tokensOut,
      latencyMs: record.runMs,
      costUsd: record.costUsd,
      cachedInputTokens: null,
      join_confidence: confidence(run !== undefined || turn !== undefined, run === undefined && turn !== undefined,),
      evidence_refs,
    },);
  }

  return out.sort((a, b,) => a.source.localeCompare(b.source,) || a.sourceId.localeCompare(b.sourceId,));
}

/** Read the tail of the JSONL log. Bad lines are skipped, never guessed. */
function readExecLog(path?: string,): HarnessRunRecord[] {
  if (path === undefined) { return []; }
  let text: string;
  try {
    text = fs.readFileSync(path, "utf8",);
  } catch {
    return [];
  }

  const out: HarnessRunRecord[] = [];
  for (const line of text.split("\n",).slice(-LOG_SCAN_CAP,)) {
    const record = deserializeRun(line,);
    if (record !== null) { out.push(record,); }
  }

  return out;
}
