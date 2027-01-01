// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 540

/**
 * Wire shapes for the read-only harness endpoints (`/api/v1/harness/*`).
 *
 * These live beside the component rather than in `src/validation/schemas/`
 * because `src/routes/harness/**` owns the server half of the contract. The
 * admin tab decodes the same shape with `parseOr`, so a contract drift shows
 * up as "unexpected shape" instead of an untyped cast.
 */
import { type Static, Type, } from "@sinclair/typebox";
import { WIRE_EFFORT_LEVELS, } from "../../aux-pipeline/effort-levels";

/**
 * One row of `GET /api/v1/harness/runs`.
 *
 * `branch`, `gitSha` and `pid` are nullable, not string/number: they are the
 * git provenance a run records, and a run logged outside a checkout (or a
 * hand-written / legacy JSONL line) has none. `HarnessRunSummary` declares
 * them `string | null` / `number | null` and the server passes the nulls
 * straight through, so a non-nullable schema here made `parseOr` reject the
 * WHOLE response for a run with no branch - the admin tab then rendered an
 * "unexpected shape" error instead of the row.
 *
 * `taskType` and `result` stay `Type.String()` even though the server types
 * them as closed unions: `deserializeRun` coerces both, so an unknown
 * `task_type` becomes `"other"` and an unknown `result` becomes `"error"`
 * before the row ever reaches the API. A `Type.Union` of literals here would
 * reject the entire runs response over one odd historical row, turning a
 * cosmetic anomaly into a blank table. The coerced value renders fine -
 * `failed` is a `!== "ok"` comparison, so an unrecognised result is simply
 * counted as a failure.
 */
export const HarnessRunSummarySchema = Type.Object({
  runId: Type.String(),
  ts: Type.String(),
  durationMs: Type.Number(),
  task: Type.String(),
  taskType: Type.String(),
  model: Type.String(),
  toolCount: Type.Number(),
  result: Type.String(),
  error: Type.Union([Type.String(), Type.Null(),],),
  costUsd: Type.Number(),
  tokensIn: Type.Number(),
  tokensOut: Type.Number(),
  // Git provenance, absent when the run had no checkout to read it from.
  branch: Type.Union([Type.String(), Type.Null(),],),
  gitSha: Type.Union([Type.String(), Type.Null(),],),
  pid: Type.Union([Type.Number(), Type.Null(),],),
  // Turn correlation id; null on every line written before turns were
  // correlated, and on paths with no turn in scope (an initial greeting).
  turnId: Type.Union([Type.String(), Type.Null(),],),
  // Instance slug that recorded the run; null on every line written before
  // per-instance attribution existed.
  instanceId: Type.Union([Type.String(), Type.Null(),],),
},);

/**
 * `GET /api/v1/harness/runs/:runId` — the summary plus the activity fields.
 *
 * Composed from {@link HarnessRunSummarySchema} rather than restated, so the
 * two endpoints cannot drift on a shared field: the detail endpoint returns
 * `durationMs` (not the persisted `runMs`) and a non-null `costUsd` (not the
 * record's null), and pinning it to the summary schema is what keeps that true.
 */
export const HarnessRunDetailSchema = Type.Composite([
  HarnessRunSummarySchema,
  Type.Object({
    tools: Type.Array(Type.String(),),
    pattern: Type.String(),
    // A string, not a nullable: the record field is `""` when there is no
    // detail, so this is never null on the wire.
    patternDetail: Type.String(),
    toolingGap: Type.Union([Type.String(), Type.Null(),],),
    msg: Type.Union([Type.String(), Type.Null(),],),
  },),
],);

/** `GET /api/v1/harness/runs` body. */
export const HarnessRunsResponse = Type.Object({
  items: Type.Array(HarnessRunSummarySchema,),
},);

/** One listed sandbox entry (`GET /api/v1/harness/runs/:runId/files`). */
export const HarnessSandboxEntrySchema = Type.Object({
  name: Type.String({},),
  /** Repo-relative path from the sandbox root, `/`-separated. */
  path: Type.String({},),
  type: Type.Union([Type.Literal("file",), Type.Literal("dir",),],),
  size: Type.Number({},),
  mtimeMs: Type.Number({},),
},);

/** `GET /api/v1/harness/runs/:runId/files` body (read-only tree, one level). */
export const HarnessSandboxFilesSchema = Type.Object({
  /** Repo-relative sandbox root, so the client can build editor links. */
  root: Type.String({},),
  /** The listed subdirectory, `""` for the root. */
  path: Type.String({},),
  entries: Type.Array(HarnessSandboxEntrySchema,),
},);

/**
 * `GET /api/v1/harness/runs/:runId/file` body — the capped, binary-refused
 * content of one sandbox file.
 */
export const HarnessSandboxFileReadSchema = Type.Object({
  /** Repo-relative path from the sandbox root, `/`-separated. */
  path: Type.String({},),
  text: Type.String({},),
  /** True when the file was larger than the server's read cap. */
  truncated: Type.Boolean({},),
},);
/** The file read, nullable — "no file open" is exactly the bad-response state. */
export const HarnessSandboxFileReadNullable = Type.Union([HarnessSandboxFileReadSchema, Type.Null(),],);

/**
 * The listing, nullable — `parseOr` needs a fallback of the schema's own
 * static type, and "no tree loaded" is exactly the state after a bad
 * response, so the nullability lives in the schema instead of a cast.
 */
export const HarnessSandboxFilesNullable = Type.Union([HarnessSandboxFilesSchema, Type.Null(),],);

/**
 * The detail record, nullable — `parseOr` needs a fallback of the schema's own
 * static type, and "no detail loaded" is exactly the state after a bad
 * response, so the nullability lives in the schema instead of a cast.
 */
export const HarnessRunDetailNullable = Type.Union([HarnessRunDetailSchema, Type.Null(),],);

/**
 * The numeric rollup counters every grouping shares, declared once because
 * `byModel`, `byTaskType`, `byPattern` and `totals` all carry the same subset
 * and repeating the field lists inline was a jscpd clone.
 */

/** runs + failures: the pair on every grouping. */
const runsFailures = { runs: Type.Number(), failures: Type.Number(), } as const;
/** The latency average, which only the wider rollups report. */
const avgMs = { avgMs: Type.Number(), } as const;
/** The money/token fields, model rollup and totals only. */
const usage = { costUsd: Type.Number(), tokensIn: Type.Number(), tokensOut: Type.Number(), } as const;

const HarnessByModelSchema = Type.Object({
  model: Type.String(),
  ...runsFailures,
  ...avgMs,
  ...usage,
},);

const HarnessByTaskTypeSchema = Type.Object({
  taskType: Type.String(),
  ...runsFailures,
  ...avgMs,
},);

const HarnessByPatternSchema = Type.Object({
  pattern: Type.String(),
  ...runsFailures,
},);

const HarnessToolingGapSchema = Type.Object({
  toolingGap: Type.String(),
  count: Type.Number(),
},);

/** `GET /api/v1/harness/stats` body. */
export const HarnessStatsSchema = Type.Object({
  totals: Type.Object({
    ...runsFailures,
    ...usage,
    ...avgMs,
  },),
  byModel: Type.Array(HarnessByModelSchema,),
  byTaskType: Type.Array(HarnessByTaskTypeSchema,),
  byPattern: Type.Array(HarnessByPatternSchema,),
  toolingGaps: Type.Array(HarnessToolingGapSchema,),
},);

/**
 * Binary availability of one harness profile (TASK-optional-dep-packaging):
 * a discriminated verdict — the binary's `--version` first line when
 * spawnable, otherwise why the configured command cannot start. Probed
 * lazily against the admin-configured argv only; never at module load.
 */
export const HarnessAvailabilitySchema = Type.Union([
  Type.Object({
    available: Type.Literal(true,),
    /** First line of the binary's `--version` output; null when it printed none. */
    version: Type.Union([Type.String(), Type.Null(),],),
  },),
  Type.Object({
    available: Type.Literal(false,),
    /** Why the configured command cannot be spawned (not found / spawn error). */
    reason: Type.String({},),
  },),
],);

/** Static view of {@link HarnessAvailabilitySchema} for typed row shaping. */
export type HarnessAvailabilityView = Static<typeof HarnessAvailabilitySchema>;

/**
 * One use-class row of the admin ToS checklist: matrix verdict, provenance
 * note and the exact ack key a toggle writes. Mirrors
 * `HarnessUseSettingsView` on the server.
 */
export const HarnessUseSettingsSchema = Type.Object({
  use: Type.String(),
  /** `allowed` | `denied` (never ackable) | `unknown` (ackable). */
  verdict: Type.String(),
  acknowledged: Type.Boolean(),
  optIn: Type.Optional(Type.String(),),
  confidence: Type.Optional(Type.String(),),
  sourceKind: Type.Optional(Type.String(),),
  sourceUrl: Type.Optional(Type.String(),),
  effectiveFrom: Type.Optional(Type.String(),),
  noteKey: Type.Optional(Type.String(),),
  /** Exact store key a toggle writes: `<matrixVersion>:<profile>:<use>`. */
  ackKey: Type.String(),
},);

/** Static view of {@link HarnessUseSettingsSchema} for typed row shaping. */
export type HarnessUseSettingsView = Static<typeof HarnessUseSettingsSchema>;

/** Read-only prompt data-use metadata shown in the admin ToS table (never a gate). */
export const HarnessDataUseSchema = Type.Object({
  promptTraining: Type.Union([Type.Literal("prohibited",), Type.Literal("permitted",), Type.Literal("unknown",),],),
  retention: Type.Union([Type.String(), Type.Null(),],),
  regionNoteKey: Type.String(),
  effectiveFrom: Type.Union([Type.String(), Type.Null(),],),
  checkedAt: Type.String(),
  sourceUrl: Type.Union([Type.String(), Type.Null(),],),
  confidence: Type.String(),
  sourceKind: Type.String(),
},);

/** Static view of {@link HarnessDataUseSchema} for typed row shaping. */
export type HarnessDataUseView = Static<typeof HarnessDataUseSchema>;

/**
 * One configured profile of `GET /api/v1/harness/settings`, decorated with
 * the static provider ToS matrix (`integrations/harness/provider-tos.ts`):
 * usage classes, subscription flag and the localized note key travel on the
 * wire so the panel renders the matrix without importing server modules.
 */
export const HarnessProfileSettingsSchema = Type.Object({
  name: Type.String(),
  /** `harness` flavor, defaulted to `"omp"` when the profile omitted it. */
  flavor: Type.String(),
  /** Transport driving the profile (only ACP stdio is implemented). */
  transport: Type.Literal("acp",),
  /** Proven auth mode from file/override config; optional for cached clients. */
  authMode: Type.Optional(Type.String(),),
  usageClasses: Type.Array(Type.String(),),
  subscriptionBacked: Type.Boolean(),
  /** Non-programming entitlement restriction (flavor x auth-mode); optional for cached clients. */
  restriction: Type.Optional(Type.String(),),
  /** Provider ToS matrix version the acks are keyed by; optional for cached clients. */
  tosMatrixVersion: Type.Optional(Type.Number(),),
  /** Locale key (`harness.tos.note.*`) of the provider ToS note. */
  noteKey: Type.String(),
  tosGrayzoneAcknowledged: Type.Boolean(),
  /** Admin non-programming ToS acknowledgement in force; optional for cached clients. */
  nonprogrammingTosAcknowledged: Type.Optional(Type.Boolean(),),
  /** Per-use ToS checklist; optional for cached clients. */
  tosUses: Type.Optional(Type.Array(HarnessUseSettingsSchema,),),
  /** Read-only prompt data-use metadata; optional for cached clients. */
  dataUse: Type.Optional(HarnessDataUseSchema,),
  /** Admin activation intent; a DB-only profile stays disabled. */
  enabled: Type.Optional(Type.Boolean(),),
  /** True when the name has no file-backed command — draft, never dispatchable. */
  fileCommandRequired: Type.Optional(Type.Boolean(),),
  /** Binary availability verdict for the profile's configured command. */
  availability: HarnessAvailabilitySchema,
},);

// Profile CRUD body schema: see ./admin-harness-profile-schema.ts.

/** `GET /api/v1/harness/settings` body (also the PUT/CRUD response shape). */
export const HarnessSettingsResponse = Type.Object({
  enabled: Type.Boolean(),
  /** `harness.acp.enabled` from the boot-time file config snapshot. */
  bootEnabled: Type.Optional(Type.Boolean(),),
  /** Whether boot composed a runtime (false when file config disabled it). */
  runtimeComposed: Type.Optional(Type.Boolean(),),
  /** Effective enable is on but no runtime exists until a server restart. */
  restartRequired: Type.Optional(Type.Boolean(),),
  profiles: Type.Array(HarnessProfileSettingsSchema,),
  /**
   * RSI repo-access tier master switch (DANGEROUS, default off). Optional in
   * the schema for back-compat with cached clients; the server always sets it.
   */
  repoAccessEnabled: Type.Optional(Type.Boolean(),),
},);

/** Static view of {@link HarnessSettingsResponse} for typed row shaping. */
export type HarnessSettingsView = Static<typeof HarnessSettingsResponse>;

/**
 * The settings payload, nullable — `parseOr` needs a fallback of the schema's
 * own static type, and "no settings loaded" is exactly the state after a bad
 * response, so the nullability lives in the schema instead of a cast.
 */
export const HarnessSettingsNullable = Type.Union([HarnessSettingsResponse, Type.Null(),],);

/**
 * One permission ask parked for human approval
 * (`GET /api/v1/harness/permissions`). `input` is the harness's raw
 * `session/request_permission` params — pass-through, deliberately untyped.
 */
export const HarnessPendingPermissionSchema = Type.Object({
  id: Type.String({},),
  profile: Type.String({},),
  tool: Type.Union([Type.String({},), Type.Null(),],),
  input: Type.Unknown(),
  cwd: Type.String({},),
  arrival: Type.Number({},),
  /**
   * Why the ask could not be answered when it arrived, or null while it
   * awaits a decision. Optional for back-compat with cached clients; the
   * server always sets it.
   */
  undeliverableReason: Type.Optional(Type.Union([Type.String({},), Type.Null(),],),),
},);

/** `GET /api/v1/harness/permissions` body (FIFO order, oldest first). */
export const HarnessPermissionsResponse = Type.Object({
  items: Type.Array(HarnessPendingPermissionSchema,),
},);

/** `POST /api/v1/harness/permissions/:id/approve|deny` body. */
export const HarnessPermissionDecisionResponse = Type.Object({
  ok: Type.Boolean({},),
},);

/**
 * One recorded root-change request waiting for an admin decision
 * (`GET /api/v1/harness/escalations`).
 */
export const HarnessPendingEscalationSchema = Type.Object({
  id: Type.String({},),
  subjectId: Type.String({},),
  kind: Type.String({},),
  targetPath: Type.String({},),
  rationale: Type.String({},),
  createdAt: Type.String({},),
},);

/** `GET /api/v1/harness/escalations` body (oldest first). */
export const HarnessEscalationsResponse = Type.Object({
  items: Type.Array(HarnessPendingEscalationSchema,),
},);

/** `POST /api/v1/harness/escalations/:id/approve|deny` body. */
export const HarnessEscalationDecisionResponse = Type.Object({
  ok: Type.Boolean({},),
},);

/** Static view of {@link HarnessPendingPermissionSchema} for typed shaping. */
export type HarnessPendingPermission = Static<typeof HarnessPendingPermissionSchema>;

/** Static view of {@link HarnessPermissionsResponse}. */
export type HarnessPermissionsView = Static<typeof HarnessPermissionsResponse>;

/**
 * Capability facts merged onto a discovered model from the static
 * capability table (`src/admin/model-capabilities.ts`); null on the entry
 * when the table does not know the model.
 */
export const HarnessModelCapabilitiesSchema = Type.Object({
  contextWindow: Type.Union([Type.Number({},), Type.Null(),],),
  maxOutput: Type.Union([Type.Number({},), Type.Null(),],),
  supportsTools: Type.Boolean({},),
  supportsVision: Type.Boolean({},),
  supportsThinking: Type.Boolean({},),
  modalities: Type.Array(Type.String({},),),
},);

/**
 * One model discovered for a harness profile
 * (`GET /api/v1/harness/models`). `source` discriminates harness-verified
 * ids (a live connection's listing) from static fallbacks (configured tier
 * models); `reason` explains a static fallback and is absent on
 * harness-reported entries.
 */
export const HarnessDiscoveredModelSchema = Type.Object({
  profile: Type.String({},),
  harness: Type.String({},),
  model: Type.String({},),
  source: Type.Union([Type.Literal("harness",), Type.Literal("static",),],),
  reason: Type.Optional(Type.String({},),),
  capabilities: Type.Union([HarnessModelCapabilitiesSchema, Type.Null(),],),
},);

/** `GET /api/v1/harness/models` body (profiles in preference order). */
export const HarnessModelsResponse = Type.Object({
  items: Type.Array(HarnessDiscoveredModelSchema,),
},);

/** Static view of {@link HarnessDiscoveredModelSchema}. */
export type HarnessDiscoveredModel = Static<typeof HarnessDiscoveredModelSchema>;

/** Static view of {@link HarnessModelsResponse}. */
export type HarnessModelsView = Static<typeof HarnessModelsResponse>;

// ── Turn queue (TASK-harness-multi-agent-turn-queue) ──────────────────

/**
 * Reasoning-effort levels a queued harness turn may request or report. The
 * union is built from the shared wire vocabulary (`HarnessEffortLevel` is
 * `WireEffortLevel`), so a new level lands in one place.
 */
const HarnessEffortLevelSchema = Type.Union(WIRE_EFFORT_LEVELS.map((level,) => Type.Literal(level,)),);

/** The common fields every queue-turn state carries. */
const HarnessQueueTurnBaseFields = {
  id: Type.String({},),
  batchId: Type.String({},),
  profile: Type.String({},),
  prompt: Type.String({},),
  chatId: Type.String({},),
  actorId: Type.String({},),
  createdAt: Type.String({},),
  /** Stored scheduling priority (higher claims first). */
  priority: Type.Integer({},),
  /** Requested reasoning-effort level; absent = the harness's own default. */
  effort: Type.Optional(HarnessEffortLevelSchema,),
} as const;

/**
 * One turn of the harness queue (`GET /api/v1/harness/queue`) — a
 * discriminated union on `status`, one shape per state, so a completed turn
 * cannot carry an error and a failed one cannot lack one.
 */
/**
 * The canonical queue-turn status vocabulary, shared by the wire union below
 * and by `GET /api/v1/harness/queue?status=` filtering.
 */
export const HarnessQueueTurnStatusSchema = Type.Union([
  Type.Literal("queued",),
  Type.Literal("running",),
  Type.Literal("completed",),
  Type.Literal("failed",),
  Type.Literal("cancelled",),
],);

export const HarnessQueuedTurnSchema = Type.Union([
  Type.Object({
    ...HarnessQueueTurnBaseFields,
    status: Type.Literal("queued",),
  },),
  Type.Object({
    ...HarnessQueueTurnBaseFields,
    status: Type.Literal("running",),
    startedAt: Type.String({},),
  },),
  Type.Object({
    ...HarnessQueueTurnBaseFields,
    status: Type.Literal("completed",),
    startedAt: Type.String({},),
    finishedAt: Type.String({},),
    /** The assistant row the turn landed in. */
    resultMessageId: Type.String({},),
  },),
  Type.Object({
    ...HarnessQueueTurnBaseFields,
    status: Type.Literal("failed",),
    startedAt: Type.Union([Type.String({},), Type.Null(),],),
    finishedAt: Type.String({},),
    /** The dispatch refusal vocabulary (`harness_disabled` …) + `interrupted`. */
    errorCode: Type.String({},),
    errorMessage: Type.String({},),
  },),
  Type.Object({
    ...HarnessQueueTurnBaseFields,
    status: Type.Literal("cancelled",),
    finishedAt: Type.Union([Type.String({},), Type.Null(),],),
  },),
],);

/**
 * Live read-only occupancy: no ceiling policy, no scheduling input. A null
 * ceiling means the process-wide shared admission budget is disabled.
 */
const HarnessQueueOccupancySchema = Type.Object({
  shared: Type.Object({ inUse: Type.Number(), ceiling: Type.Union([Type.Number(), Type.Null(),],), },),
  byProfile: Type.Array(Type.Object({ profile: Type.String(), queued: Type.Number(), running: Type.Number(), },),),
},);

/** Static view of the occupancy signal on `GET /api/v1/harness/queue`. */
export type HarnessQueueOccupancy = Static<typeof HarnessQueueOccupancySchema>;

/** `GET /api/v1/harness/queue` body (newest first). */
export const HarnessQueueResponse = Type.Object({
  items: Type.Array(HarnessQueuedTurnSchema,),
  occupancy: Type.Optional(HarnessQueueOccupancySchema,),
},);

/**
 * `POST /api/v1/harness/queue` create body, shared by the route and the TUI.
 * Emptiness stays a service refusal (`empty_batch`), not a schema minimum.
 */
export const HarnessQueueEnqueueRequest = Type.Object({
  turns: Type.Array(Type.Object({
    profile: Type.String({ minLength: 1, },),
    prompt: Type.String({ minLength: 1, },),
    chatId: Type.String({ minLength: 1, },),
    actorId: Type.String({ minLength: 1, },),
    turnKey: Type.Optional(Type.String({ minLength: 1, },),),
    personaId: Type.Optional(Type.String({ minLength: 1, },),),
    model: Type.Optional(Type.String({ minLength: 1, },),),
    effort: Type.Optional(HarnessEffortLevelSchema,),
    priority: Type.Optional(Type.Number(),),
    deadline: Type.Optional(Type.String({ format: "date-time", },),),
    worktreeRef: Type.Optional(Type.String(),),
  },),),
  batchId: Type.Optional(Type.String({ minLength: 1, },),),
},);

/** Static view of {@link HarnessQueueEnqueueRequest}. */
export type HarnessQueueEnqueueRequest = Static<typeof HarnessQueueEnqueueRequest>;
/** `POST /api/v1/harness/queue` body — the batch was accepted and queued. */
export const HarnessQueueEnqueueResponse = Type.Object({
  batchId: Type.String({},),
  turnIds: Type.Array(Type.String({},),),
},);

/** `POST /api/v1/harness/queue/turns/:id/cancel` body. */
export const HarnessQueueCancelResponse = Type.Object({
  ok: Type.Boolean({},),
},);

// ── Usage ledger + admin metrics ───────────────────────────────────────────

/** One row of `GET /api/v1/harness/ledger` (the raw ledger snapshot). */
export const HarnessLedgerRowSchema = Type.Object({
  profile: Type.String(),
  dispatchesInWindow: Type.Number(),
  tokensInDay: Type.Number(),
  quotaResetAt: Type.Union([Type.Number(), Type.Null(),],),
},);

/** `GET /api/v1/harness/ledger` body. */
export const HarnessLedgerResponse = Type.Object({
  items: Type.Array(HarnessLedgerRowSchema,),
},);

/** Static view of one ledger row, for typed table shaping. */
export type HarnessLedgerRow = Static<typeof HarnessLedgerRowSchema>;

/** One row of `GET /api/v1/harness/usage` (ledger snapshot + breaker state). */
export const HarnessUsageRowSchema = Type.Object({
  profile: Type.String(),
  breakerOpen: Type.Boolean(),
  breakerTrips: Type.Number(),
  breakerCooldownRemainingMs: Type.Number(),
  // Additive fields: old payloads still decode; the admin panel reads one
  // unified /harness/usage row for both the ledger and breaker columns.
  dispatchesInWindow: Type.Optional(Type.Number(),),
  tokensInDay: Type.Optional(Type.Number(),),
  quotaResetAt: Type.Optional(Type.Union([Type.Number(), Type.Null(),],),),
  quotaSurface: Type.Optional(Type.String(),),
  tokensPerDayCap: Type.Optional(Type.Union([Type.Number(), Type.Null(),],),),
  remainingTokensInDay: Type.Optional(Type.Union([Type.Number(), Type.Null(),],),),
  rpmCap: Type.Optional(Type.Union([Type.Number(), Type.Null(),],),),
  remainingDispatches: Type.Optional(Type.Union([Type.Number(), Type.Null(),],),),
},);

/** `GET /api/v1/harness/usage` body. */
export const HarnessUsageResponse = Type.Object({
  items: Type.Array(HarnessUsageRowSchema,),
},);

/** Static view of one usage row, for typed table shaping. */
export type HarnessUsageRow = Static<typeof HarnessUsageRowSchema>;

/**
 * Admin-only Prometheus families that `/harness/metrics` adds over the public
 * scrape. The shared families are already covered by the stats cards.
 */
const HARNESS_ADMIN_FAMILIES = [
  "loop_lore_harness_dispatch_total",
  "loop_lore_harness_profile_dispatch_total",
  "loop_lore_harness_profile_quota_reset_epoch_seconds",
  "loop_lore_harness_profile_info",
  "loop_lore_harness_profile_available",
] as const;

/**
 * Pull the admin-only sample lines out of a Prometheus exposition body.
 * @param text - raw `GET /api/v1/harness/metrics` response text
 * @returns the sample lines (HELP/TYPE metadata lines excluded)
 */
export function decodeHarnessAdminSignals(text: string,): string[] {
  return text.split("\n",).filter((line,) => HARNESS_ADMIN_FAMILIES.some((family,) => line.startsWith(`${family}{`,)));
}

// ── Tooling failure reports ────────────────────────────────────────────────

/**
 * One row of `GET /api/v1/harness/reports` — mirrors the route's
 * `ToolingReportRow` wire shape (snake_case columns as served).
 */
export const HarnessReportRowSchema = Type.Object({
  id: Type.String(),
  ts: Type.String(),
  source: Type.String(),
  category: Type.String(),
  tool: Type.String(),
  attempt: Type.Union([Type.Integer(), Type.Null(),],),
  max_attempts: Type.Union([Type.Integer(), Type.Null(),],),
  detail: Type.String(),
  duration_ms: Type.Union([Type.Integer(), Type.Null(),],),
  profile: Type.Union([Type.String(), Type.Null(),],),
  branch: Type.Union([Type.String(), Type.Null(),],),
  git_sha: Type.Union([Type.String(), Type.Null(),],),
  instance_id: Type.String(),
  dedupe_key: Type.Union([Type.String(), Type.Null(),],),
  count: Type.Number(),
  last_seen: Type.Union([Type.String(), Type.Null(),],),
},);

/** `GET /api/v1/harness/reports` body. */
export const HarnessReportsResponse = Type.Object({
  items: Type.Array(HarnessReportRowSchema,),
  total: Type.Number(),
},);

/** Nullable for `parseOr`: no list loaded is the same state as a bad response. */
export const HarnessReportsNullable = Type.Union([HarnessReportsResponse, Type.Null(),],);

/** Static view of one tooling report row, for typed table shaping. */
export type HarnessReportRow = Static<typeof HarnessReportRowSchema>;
