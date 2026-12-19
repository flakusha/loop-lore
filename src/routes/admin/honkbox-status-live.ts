// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 353
// Cohesive live-reads bridge: queue/warnings/memory projections share the scrubbed status view and per-section degrade handling.

/**
 * Live honkbox reads for the admin status panel: `GET /v1/queue`,
 * `GET /v1/status/warnings` and `GET /v1/memory` bridged into the status
 * view. Every payload is projected onto counts, kinds and fixed labels —
 * job ids/models are the only free text carried (they are registry slugs,
 * never paths or credentials), and warning messages have absolute paths
 * reduced to basenames. A failed read degrades its own section with a
 * named reason; it never fails the cached capability view. There is
 * deliberately no `/metrics` forwarder (the plan verdict: YAGNI until a
 * consumer names a need).
 */

import { t, } from "elysia";
import type { HonkboxEndpoint, } from "../../integrations/honkbox/endpoint";
import { honkboxChatBaseUrl, } from "../../integrations/honkbox/provider-config";
import { safeFetch, } from "../../utils";

/** Cap on projected running-job rows. */
const MAX_JOBS = 50;

/** Cap on projected warning rows (honkbox already caps at 64). */
const MAX_WARNINGS = 64;

/** One live-queue job row (kind/state only when the server named them). */
export interface HonkboxLiveJobView {
  readonly id: string | null;
  readonly kind: string;
  readonly model: string | null;
  readonly state: string;
  readonly position: number;
  readonly ttlSecs: number;
}

/** Resource amounts as numbers; byte/thread budgets are null when unmanaged. */
export interface HonkboxLiveAmountsView {
  readonly gpuSlots: number;
  readonly vramBytes: number | null;
  readonly ramBytes: number | null;
  readonly cpuThreads: number | null;
}

/** Committed lease estimates (never device measurements). */
export interface HonkboxLiveCommittedView {
  readonly gpuSlots: number;
  readonly vramBytes: number;
  readonly ramBytes: number;
  readonly cpuThreads: number;
}

/** One per-kind ledger row. */
export interface HonkboxLiveKindView {
  readonly kind: string;
  readonly queueDepth: number;
  readonly running: number;
  readonly committed: HonkboxLiveCommittedView;
}

/** Live queue section; counts kind to the cached capability queue. */
export interface HonkboxLiveQueueView {
  readonly live: boolean;
  readonly reason: string | null;
  readonly gpuSlots: number | null;
  readonly queued: number | null;
  readonly queueWaitSecs: number | null;
  readonly jobs: readonly HonkboxLiveJobView[];
  readonly capacities: HonkboxLiveAmountsView | null;
  readonly committed: HonkboxLiveCommittedView | null;
  readonly perKind: readonly HonkboxLiveKindView[];
}

/** One startup warning with path tokens reduced to basenames. */
export interface HonkboxLiveWarningView {
  readonly code: string;
  readonly source: string;
  readonly message: string;
}

/** Live warnings section. */
export interface HonkboxLiveWarningsView {
  readonly live: boolean;
  readonly reason: string | null;
  readonly warnings: readonly HonkboxLiveWarningView[];
}

/** Live memory section (resident slugs and budget numbers only). */
export interface HonkboxLiveMemoryView {
  readonly live: boolean;
  readonly reason: string | null;
  readonly residentSlugs: readonly string[];
  readonly llmMaxLoaded: number | null;
  readonly llmTtlSecs: number | null;
  readonly gpuSlotBusy: boolean | null;
  readonly vramBudgetBytes: number | null;
  readonly vramCommittedBytes: number | null;
  readonly vramHeadroomBytes: number | null;
  readonly oomNearMisses: number | null;
  readonly prefixCount: number;
}

/** All live sections bridged into the status view. */
export interface HonkboxLiveReads {
  readonly queue: HonkboxLiveQueueView;
  readonly warnings: HonkboxLiveWarningsView;
  readonly memory: HonkboxLiveMemoryView;
}

const HonkboxLiveAmountsResponse = t.Object({
  gpuSlots: t.Integer(),
  vramBytes: t.Union([t.Integer(), t.Null(),],),
  ramBytes: t.Union([t.Integer(), t.Null(),],),
  cpuThreads: t.Union([t.Integer(), t.Null(),],),
},);

const HonkboxLiveCommittedResponse = t.Object({
  gpuSlots: t.Integer(),
  vramBytes: t.Integer(),
  ramBytes: t.Integer(),
  cpuThreads: t.Integer(),
},);

/** Response schema for the live queue section. */
export const HonkboxLiveQueueResponse = t.Object({
  live: t.Boolean(),
  reason: t.Union([t.String(), t.Null(),],),
  gpuSlots: t.Union([t.Integer(), t.Null(),],),
  queued: t.Union([t.Integer(), t.Null(),],),
  queueWaitSecs: t.Union([t.Integer(), t.Null(),],),
  jobs: t.Array(t.Object({
    id: t.Union([t.String(), t.Null(),],),
    kind: t.String(),
    model: t.Union([t.String(), t.Null(),],),
    state: t.String(),
    position: t.Integer(),
    ttlSecs: t.Integer(),
  },),),
  capacities: t.Union([HonkboxLiveAmountsResponse, t.Null(),],),
  committed: t.Union([HonkboxLiveCommittedResponse, t.Null(),],),
  perKind: t.Array(t.Object({
    kind: t.String(),
    queueDepth: t.Integer(),
    running: t.Integer(),
    committed: HonkboxLiveCommittedResponse,
  },),),
},);

/** Response schema for the live warnings section. */
export const HonkboxLiveWarningsResponse = t.Object({
  live: t.Boolean(),
  reason: t.Union([t.String(), t.Null(),],),
  warnings: t.Array(t.Object({
    code: t.String(),
    source: t.String(),
    message: t.String(),
  },),),
},);

/** Response schema for the live memory section. */
export const HonkboxLiveMemoryResponse = t.Object({
  live: t.Boolean(),
  reason: t.Union([t.String(), t.Null(),],),
  residentSlugs: t.Array(t.String(),),
  llmMaxLoaded: t.Union([t.Integer(), t.Null(),],),
  llmTtlSecs: t.Union([t.Integer(), t.Null(),],),
  gpuSlotBusy: t.Union([t.Boolean(), t.Null(),],),
  vramBudgetBytes: t.Union([t.Integer(), t.Null(),],),
  vramCommittedBytes: t.Union([t.Integer(), t.Null(),],),
  vramHeadroomBytes: t.Union([t.Integer(), t.Null(),],),
  oomNearMisses: t.Union([t.Integer(), t.Null(),],),
  prefixCount: t.Integer(),
},);

/** Fail-closed empty live reads (endpoint or probe unavailable). */
export function emptyLiveReads(): HonkboxLiveReads {
  return {
    queue: {
      live: false,
      reason: null,
      gpuSlots: null,
      queued: null,
      queueWaitSecs: null,
      jobs: [],
      capacities: null,
      committed: null,
      perKind: [],
    },
    warnings: { live: false, reason: null, warnings: [], },
    memory: {
      live: false,
      reason: null,
      residentSlugs: [],
      llmMaxLoaded: null,
      llmTtlSecs: null,
      gpuSlotBusy: null,
      vramBudgetBytes: null,
      vramCommittedBytes: null,
      vramHeadroomBytes: null,
      oomNearMisses: null,
      prefixCount: 0,
    },
  };
}

/** @param value - unknown JSON value
 * @returns a finite non-negative integer, or undefined */
function asCount(value: unknown,): number | undefined {
  return typeof value === "number" && Number.isFinite(value,) && value >= 0
    ? Math.trunc(value,)
    : undefined;
}

/** @param value - unknown JSON value
 * @returns the value when a non-empty string, else undefined */
function asText(value: unknown,): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** @param value - unknown JSON value
 * @returns an object view, or undefined for non-objects/arrays */
function asRecord(value: unknown,): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value,)
    ? value as Record<string, unknown>
    : undefined;
}

/** @param value - unknown JSON value
 * @returns only the numeric amount rows, or undefined when absent */
function asAmounts(value: unknown,): HonkboxLiveAmountsView | undefined {
  const row = asRecord(value,);
  const gpuSlots = asCount(row?.gpu_slots,);
  if (!row || gpuSlots === undefined) { return undefined; }
  return {
    gpuSlots,
    vramBytes: asCount(row.vram_bytes,) ?? null,
    ramBytes: asCount(row.ram_bytes,) ?? null,
    cpuThreads: asCount(row.cpu_threads,) ?? null,
  };
}

/** @param value - unknown JSON value
 * @returns only the numeric committed rows, or undefined when absent */
function asCommitted(value: unknown,): HonkboxLiveCommittedView | undefined {
  const row = asRecord(value,);
  if (!row) { return undefined; }
  return {
    gpuSlots: asCount(row.gpu_slots,) ?? 0,
    vramBytes: asCount(row.vram_bytes,) ?? 0,
    ramBytes: asCount(row.ram_bytes,) ?? 0,
    cpuThreads: asCount(row.cpu_threads,) ?? 0,
  };
}

/** @param message - raw honkbox warning text (may embed paths)
 * @returns the message with absolute path tokens reduced to basenames */
function scrubWarningMessage(message: string,): string {
  return message.replace(/\/[^\s"'`]+/g, (token,) => token.split("/",).filter(Boolean,).pop() ?? token,);
}

/** Map an HTTP status onto the panel reason vocabulary (no upstream text). */
function reasonForStatus(status: number,): string {
  return status === 401
    ? "auth-rejected"
    : status === 403
    ? "scope-denied"
    : `http-${status}`;
}

/**
 * Fetch one live read, mapping every failure onto a reason code.
 * @param url - absolute honkbox URL
 * @param apiKey - bearer credential, when configured
 * @param timeoutMs - per-request deadline
 * @returns the parsed payload, or the reason code
 */
async function fetchLiveSection(
  url: string,
  apiKey: string | undefined,
  timeoutMs: number,
): Promise<{ data: unknown } | { reason: string }> {
  const result = await safeFetch<unknown>(url, {
    handle401: false,
    includeErrorBody: false,
    timeout: timeoutMs,
    ...(apiKey ? { headers: { Authorization: `Bearer ${apiKey}`, }, } : {}),
  },);

  if (!result.ok) {
    return {
      reason: !result.status ? "unreachable" : reasonForStatus(result.status,),
    };
  }

  return { data: result.data, };
}

/** @param payload - parsed `/v1/queue` document
 * @returns the projected queue view (live only when the shape parsed) */
function projectQueue(payload: unknown,): HonkboxLiveQueueView {
  const doc = asRecord(payload,);
  const rows = Array.isArray(doc?.jobs,) ? doc.jobs : [];
  const resources = asRecord(doc?.resources,);
  const perKindRows = Array.isArray(resources?.per_kind,) ? resources.per_kind : [];

  return {
    live: doc !== undefined,
    reason: doc ? null : "malformed",
    gpuSlots: asCount(doc?.gpu_slots,) ?? null,
    queued: asCount(doc?.queued,) ?? null,
    queueWaitSecs: asCount(doc?.queue_wait_secs,) ?? null,
    jobs: rows.slice(0, MAX_JOBS,).flatMap((entry, index,) => {
      const row = asRecord(entry,);
      return row
        ? [{
          id: asText(row.id,) ?? null,
          kind: asText(row.kind,) ?? "",
          model: asText(row.model,) ?? null,
          state: asText(row.state,) ?? "",
          position: asCount(row.position,) ?? index,
          ttlSecs: asCount(row.ttl_secs,) ?? 0,
        },]
        : [];
    },),
    capacities: asAmounts(resources?.capacities,) ?? null,
    committed: asCommitted(resources?.committed,) ?? null,
    perKind: perKindRows.flatMap((entry,) => {
      const row = asRecord(entry,);
      const kind = asText(row?.kind,);
      return row && kind
        ? [{
          kind,
          queueDepth: asCount(row.queue_depth,) ?? 0,
          running: asCount(row.running,) ?? 0,
          committed: asCommitted(row.committed,) ?? { gpuSlots: 0, vramBytes: 0, ramBytes: 0, cpuThreads: 0, },
        },]
        : [];
    },),
  };
}

/** @param payload - parsed `/v1/status/warnings` document
 * @returns the projected warnings view (messages path-scrubbed) */
function projectWarnings(payload: unknown,): HonkboxLiveWarningsView {
  const doc = asRecord(payload,);
  const rows = Array.isArray(doc?.warnings,) ? doc.warnings : [];

  return {
    live: doc !== undefined,
    reason: doc ? null : "malformed",
    warnings: rows.slice(0, MAX_WARNINGS,).flatMap((entry,) => {
      const row = asRecord(entry,);
      const message = asText(row?.message,);
      return row && message
        ? [{
          code: asText(row.code,) ?? "config",
          source: asText(row.source,) ?? "config",
          message: scrubWarningMessage(message,),
        },]
        : [];
    },),
  };
}

/** @param payload - parsed `/v1/memory` document
 * @returns the projected memory view (slugs and budget numbers only) */
function projectMemory(payload: unknown,): HonkboxLiveMemoryView {
  const doc = asRecord(payload,);
  const resident = Array.isArray(doc?.resident,) ? doc.resident : [];
  const capacity = asRecord(doc?.capacity,);
  const gpu = asRecord(doc?.gpu,);
  const budget = asRecord(doc?.budget,);

  return {
    live: doc !== undefined,
    reason: doc ? null : "malformed",
    residentSlugs: resident.flatMap((entry,) => {
      const slug = asText(asRecord(entry,)?.slug,);
      return slug ? [slug,] : [];
    },),
    llmMaxLoaded: asCount(capacity?.llm_max_loaded,) ?? null,
    llmTtlSecs: asCount(capacity?.llm_ttl_secs,) ?? null,
    gpuSlotBusy: typeof gpu?.slot_busy === "boolean" ? gpu.slot_busy : null,
    vramBudgetBytes: asCount(budget?.vram_budget_bytes,) ?? null,
    vramCommittedBytes: asCount(budget?.vram_committed_bytes,) ?? null,
    vramHeadroomBytes: asCount(budget?.vram_headroom_bytes,) ?? null,
    oomNearMisses: asCount(budget?.oom_near_misses,) ?? null,
    prefixCount: Array.isArray(doc?.prefix_layouts,) ? doc.prefix_layouts.length : 0,
  };
}

/**
 * Bridge the three live honkbox reads into scrubbed panel sections. Each
 * section fails closed independently with a named reason.
 * @param endpoint - resolved honkbox endpoint (base URL + optional key)
 * @param timeoutMs - per-request deadline (default 3000)
 * @returns the three projected live sections
 */
export async function fetchHonkboxLiveReads(
  endpoint: HonkboxEndpoint,
  timeoutMs = 3000,
): Promise<HonkboxLiveReads> {
  const base = honkboxChatBaseUrl(endpoint.baseUrl,);
  const settled = await Promise.allSettled([
    fetchLiveSection(`${base}/queue`, endpoint.apiKey, timeoutMs,),
    fetchLiveSection(`${base}/status/warnings`, endpoint.apiKey, timeoutMs,),
    fetchLiveSection(`${base}/memory`, endpoint.apiKey, timeoutMs,),
  ],);

  // fetchLiveSection never rejects by contract; a settled rejection still
  // maps onto the unreachable reason rather than failing the whole panel.
  const section = (
    result: PromiseSettledResult<Awaited<ReturnType<typeof fetchLiveSection>>>,
  ): Awaited<ReturnType<typeof fetchLiveSection>> =>
    result.status === "fulfilled" ? result.value : { reason: "unreachable", };

  const sections = settled.map(section,);
  const queue = sections[0] ?? { reason: "unreachable", };
  const warnings = sections[1] ?? { reason: "unreachable", };
  const memory = sections[2] ?? { reason: "unreachable", };

  return {
    queue: "reason" in queue
      ? { ...emptyLiveReads().queue, reason: queue.reason, }
      : projectQueue(queue.data,),
    warnings: "reason" in warnings
      ? { live: false, reason: warnings.reason, warnings: [], }
      : projectWarnings(warnings.data,),
    memory: "reason" in memory
      ? { ...emptyLiveReads().memory, reason: memory.reason, }
      : projectMemory(memory.data,),
  };
}
