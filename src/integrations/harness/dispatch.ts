// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 559
// Raised from 400: atomic admission + run/call DB recording are part of the
// one dispatch flow (finalize gate fix 2026-12-13).
// Cohesive harness turn dispatcher: gate, recall, select, record and persist are one flow.
// The atomic admission (role read + thread binding + gate in one transaction) is part of that flow.

/**
 * dispatch.ts — the production caller of the outbound ACP stack.
 *
 * One dispatch is one gated, attributed, recorded, persisted harness turn:
 *
 * 1. the isolation gate decides — master switch, the caller's admin role, and
 *    the admin-configured profile allowlist (the spawn argv is never the
 *    caller's);
 * 2. prior run summaries recalled from harness-scoped memory prefix the
 *    prompt (same chat only — the harness scope isolation boundary);
 * 3. the composed runtime's selector runs the turn: pinned to the gated
 *    profile when one was named, otherwise walking its failover order;
 * 4. the exec log records the run under the `harness` task type with the
 *    profile, tier and ACP session id, and the run summary is embedded as a
 *    harness-scoped memory for the next turn in this chat;
 * 5. the turn's transcript lands as chat rows and its frames reach the chat's
 *    live buffer.
 *
 * Nothing here bypasses the ToS dispatch guard (the selector skips profiles
 * whose greyzone acknowledgement is absent) or the permission queue (the
 * runtime's own factory reports asks into it, and a queued ask blocks the
 * turn until a human decides).
 */

import { type Kysely, sql, } from "kysely";
import { randomUUID, } from "node:crypto";
import { redactRemoteUrl, } from "../../agent/api/remote-redact";
import { compactHarnessRecallPrefix, } from "../../assistant/prompt-budget";
import { providerLimitFailure, type ProviderLimitLedger, SessionBudget, } from "../../assistant/session-budget";
import type { DB, } from "../../db/schema";
import { type TaskType, toHarnessTaskType, } from "../../generation/routing/task-signal";
import { appendExecLog, } from "../../harness/exec-log";
import { buildRunRecord, } from "../../harness/exec-recorder";
import { getChildLogger, type Logger, } from "../../logger";
import {
  buildHarnessMemoryPrefix,
  recallHarnessMemories,
  storeHarnessRunSummary,
} from "../../memory/harness-recall";
import { principalKind, } from "../../middleware/principal-kind";
import {
  admitAliasDispatch,
  type CostClass,
  loadAliasRegistry,
  type ModelIdentity,
} from "../../models/free-to-paid-alias";
import { hashId, record, } from "../../telemetry/service";
import { isAdminRole, resolveUserRole, } from "../../users/roles";
import { asError, } from "../../utils";
import { detectInjectionSignals, PROMPT_INJECTION_BLOCK_SCAN_SCORE, } from "../../validation/prompt-injection";
import { HarnessAuthRequiredError, type HarnessEffortLevel, } from "./adapter-types";
import { FILE_COMMAND_REFUSAL_CODE, getHarnessAdminFileConfig, } from "./admin-settings";
import { DEFAULT_HARNESS_FLAVOR, } from "./flavor-factories";
import { harnessAuthScopeEnv, resolveHarnessAuthScope, } from "./harness-auth-scope";
import { assertHarnessExecution, type HarnessIsolationVerdict, } from "./isolation-gate";
import {
  type LiveHarnessTurn,
  liveTurnAborted,
  noteLiveTurnProfile,
  registerLiveHarnessTurn,
  wrapFactoryForLiveTurn,
} from "./live-turns";
import { publishedCost, } from "./model-discovery";
import { resolvePersonaVoice, } from "./persona-voice";
import type { ProfileRegistry, } from "./profile-registry";
import { type AttributedTurn, type TurnRequirement, } from "./profile-selector";
import { resolveTurnWorktreeRoot, } from "./repo-access/principal-scope";
import { recordHarnessRunAndCall, } from "./run-log-db";
import { type HarnessRuntime, } from "./runtime";
import { resolveThreadBinding, } from "./thread-binding";
import { HARNESS_THREAD_ID_ENV, } from "./thread-principal";
import {
  mountAuthStoreDir,
  mountThreadSecrets,
  threadSecretMountDir,
  threadSecretMountEnv,
} from "./thread-secret-mount";
import { createHarnessTurnSink, } from "./turn-sink";
import { harnessTurnStartedFrame, pushHarnessFrame, } from "./turn-sse";

import {
  buildHarnessJobLedgerSection,
  createHarnessRunsJobLedgerReader,
  type HarnessJobLedgerReader,
} from "./job-ledger";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 520
// Raised from 400: atomic admission + run/call DB recording are part of the
// one dispatch flow (finalize gate fix 2026-12-13).
// Cohesive harness turn dispatcher: gate, recall, select, record and persist are one flow.
// The atomic admission (role read + thread binding + gate in one transaction) is part of that flow.
/**
 * dispatch.ts — the production caller of the outbound ACP stack.
 *
 * One dispatch is one gated, attributed, recorded, persisted harness turn:
 *
 * 1. the isolation gate decides — master switch, the caller's admin role, and
 *    the admin-configured profile allowlist (the spawn argv is never the
 *    caller's);
 * 2. prior run summaries recalled from harness-scoped memory prefix the
 *    prompt (same chat only — the harness scope isolation boundary);
 * 3. the composed runtime's selector runs the turn: pinned to the gated
 *    profile when one was named, otherwise walking its failover order;
 * 4. the exec log records the run under the `harness` task type with the
 *    profile, tier and ACP session id, and the run summary is embedded as a
 *    harness-scoped memory for the next turn in this chat;
 * 5. the turn's transcript lands as chat rows and its frames reach the chat's
 *    live buffer.
 *
 * Nothing here bypasses the ToS dispatch guard (the selector skips profiles
 * whose greyzone acknowledgement is absent) or the permission queue (the
 * runtime's own factory reports asks into it, and a queued ask blocks the
 * turn until a human decides).
 */

/** Logger; null-safe — a dispatch can run beside boot. */
const log = (): Logger | null => getChildLogger("harness-acp",);

/** The routing class every ACP dispatch is classified as. */
const HARNESS_TASK_TYPE: TaskType = "harness";

/** Token ceiling for the volatile prior-run band; the user prompt keeps the rest. */
const HARNESS_RECALL_PREFIX_TOKENS = 200;

/** One dispatch model id (`provider/id`) plus profile config as an alias identity. */
function modelIdentity(model: string, profile: string, registry: ProfileRegistry,): ModelIdentity {
  const slash = model.indexOf("/",);
  return {
    provider: slash > 0 ? model.slice(0, slash,) : model,
    model: slash > 0 ? model.slice(slash + 1,) : model,
    flavor: registry.config(profile,)?.harness ?? "omp",
    profile,
  };
}

/** Live published price → gate cost class; unpriced ids stay unknown. */
function publishedCostClass(model: string,): CostClass {
  const price = publishedCost(model,);
  return price === undefined ? "unknown" : price === 0 ? "free" : "paid";
}

/** One budget guard per usage ledger, so per-session counters survive across turns. */
const turnBudgets = new WeakMap<ProviderLimitLedger, SessionBudget>();

/** The process-wide turn budget bound to a runtime's usage ledger. */
function turnBudgetFor(ledger: ProviderLimitLedger,): SessionBudget {
  let budget = turnBudgets.get(ledger,);
  if (budget === undefined) {
    budget = new SessionBudget({ ledger, },);
    turnBudgets.set(ledger, budget,);
  }

  return budget;
}

/** Why a dispatch was refused. Machine-readable, never a thrown string. */
export type HarnessDispatchCode =
  | "harness_disabled"
  | "role_denied"
  | "profile_unknown"
  | "prompt_injection_blocked"
  | "budget_exceeded"
  | "auth_required"
  | "turn_failed";

/** Alias gate refusal; kept out of the queue-row enum vocabulary. */
export type AliasDeniedCode = "alias_denied";

/** A refused dispatch. */
export class HarnessDispatchError<
  Code extends HarnessDispatchCode | AliasDeniedCode | typeof FILE_COMMAND_REFUSAL_CODE = HarnessDispatchCode,
> extends Error {
  /** Machine-readable reason. */
  readonly code: Code;

  /**
   * @param code - why the dispatch was refused
   * @param message - human-readable detail (remote credentials redacted:
   *   this text reaches the exec log, run rows and HTTP responses)
   */
  constructor(code: Code, message: string,) {
    super(redactRemoteUrl(message,),);
    this.name = "HarnessDispatchError";
    this.code = code;
  }
}

/**
 * Map a turn failure onto the API-facing dispatch refusal. An ACP auth
 * refusal keeps its code and fixed, credential-free message; everything else
 * stays a generic turn failure.
 * @param error - caught turn error
 * @returns the typed dispatch refusal.
 */
export function toHarnessDispatchError(error: unknown,): HarnessDispatchError {
  if (error instanceof HarnessDispatchError) { return error; }
  return error instanceof HarnessAuthRequiredError
    ? new HarnessDispatchError("auth_required", error.message,)
    : new HarnessDispatchError("turn_failed", asError(error,).message,);
}

/** Options for one dispatch. */
export interface DispatchHarnessTurnOptions {
  /** The composed runtime (`getHarnessRuntime()`), never a test-only build. */
  runtime: HarnessRuntime;
  /**
   * The caller's site role as seen by the caller (the enqueue-time snapshot
   * on the queue path). Audit context only — the gate re-resolves the live
   * role from the database immediately before admission and never trusts this.
   */
  role: string | null;
  /**
   * Live role resolved in the same transaction as the queue claim. When set,
   * admission refuses if the role changed since; omitted, admission resolves
   * the role itself.
   */
  admittedRole?: string | null;
  /** The authenticated user the execution is attributed to. */
  userId: string | null;
  /**
   * Exact profile name to pin. Omit, pass empty, or pass `default` to let the
   * selector's failover order pick a gated profile at run time.
   */
  profile?: string;
  /** The prompt the harness works on. */
  prompt: string;
  /**
   * Optional persona whose voice is rendered into the prompt. Resolved for
   * `userId` (the owner), never converted into a character actor.
   */
  personaId?: string;
  /** Requested model from the queued row; admission still applies every gate. */
  requestedModel?: string;
  /** Reasoning-effort level for the turn; absent = the harness's own default. */
  effort?: HarnessEffortLevel;
  /** Urgency hint from the queued payload; the selector owns its meaning. */
  priority?: number;
  /** The database the turn's rows land in. */
  database: Kysely<DB>;
  /** The chat the turn's rows belong to. */
  chatId: string;
  /** The actor the turn's rows are attributed to. */
  actorId: string;
  /** Tier preference; absent → the selector's task-type default. */
  tier?: TurnRequirement["preferredTier"];
  /** Canonical worktree branch ref read back from the queue row. */
  worktreeRef?: string;
  /** Canonical repo root for resolution; the server cwd by default. */
  repoRoot?: string;
  /** Server-resolved root; honoured only when it matches the resolved ref. */
  worktreeRoot?: string;
  /** Correlation id for the exec-log line and the rows' idempotency key. */
  turnKey?: string;
  /** Injected job-ledger read; absent uses the recall-backed default reader. */
  jobLedgerReader?: HarnessJobLedgerReader;
  /**
   * Injected budget guard; absent uses the process-wide guard bound to the
   * runtime's usage ledger (one per ledger, so counters persist across turns).
   */
  budget?: SessionBudget;
}

/** What one dispatch produced. */
export interface DispatchHarnessTurnOutcome {
  /** The finished turn, attributed to its profile, tier and model. */
  turn: AttributedTurn;
  /** The assistant row the turn landed in. */
  messageId: string;
}

/** The admission decision, made before anything runs. */
export interface HarnessAdmission {
  /** Live site role read inside the admission transaction. */
  liveRole: string | null;
  /** The allowed isolation gate (carries the thread principal when bound). */
  gate: Extract<HarnessIsolationVerdict, { allowed: true }>;
  /** The ok thread binding, when the caller is non-admin; carries its provider keys. */
  thread: Extract<Awaited<ReturnType<typeof resolveThreadBinding>>, { ok: true }> | undefined;
}

/**
 * Decide admission in one short transaction. A no-op write takes SQLite's
 * write lock first, so a concurrent role change either commits before this
 * read or waits for the decision: the role cannot change between the check
 * and the gate. `admittedRole` (the claim-time snapshot) is compared, and any
 * change fails closed.
 * @param options - the turn's caller, profile and declared thread
 * @returns the live role and the allowed gate
 * @throws {HarnessDispatchError} when the role changed since the claim or the gate refuses.
 */
export async function admitHarnessTurn(options: DispatchHarnessTurnOptions,): Promise<HarnessAdmission> {
  return options.database.transaction().execute(async (trx,) => {
    // ponytail: a no-op UPDATE is the lock primitive; give it a dedicated
    // advisory row if role writes ever leave SQLite.
    await sql`UPDATE users SET role = role WHERE id = ${options.userId}`.execute(trx,);
    const liveRole = await resolveUserRole(trx, options.userId,);
    if (options.admittedRole !== undefined && liveRole !== options.admittedRole) {
      throw new HarnessDispatchError("role_denied", "the caller's role changed after the turn was admitted",);
    }

    // A NON-admin caller runs under a THREAD binding: a server-resolved
    // principal (one user, one chat, one actor) plus the thread user's own
    // provider keys. The admin path is untouched — it never resolves a thread
    // and never sees a mount. Nothing is written to disk here: the mount is
    // materialized only once the gate has allowed the turn.
    const thread = isAdminRole(liveRole,)
      ? undefined
      : await resolveThreadBinding({
        database: trx,
        userId: options.userId,
        chatId: options.chatId,
        actorId: options.actorId,
      },);

    if (thread !== undefined && !thread.ok) {
      log()?.warn("harness dispatch refused", { code: "role_denied", reason: thread.code, },);
      throw new HarnessDispatchError("role_denied", thread.message,);
    }

    const gate = assertHarnessExecution({
      // The gate reads the whole `harness` section; the admin store keeps the
      // `acp` sub-config.
      config: { acp: getHarnessAdminFileConfig(), },
      role: liveRole,
      userId: options.userId,
      profileName: options.profile,
      // The mount is DECLARED (its dir inside the thread dir), never written:
      // a refused turn must leave no secret file behind.
      ...(thread?.ok
        ? {
          thread: {
            principal: thread.principal,
            mount: { dir: threadSecretMountDir(thread.principal.root,), files: {}, },
          },
        }
        : {}),
    },);

    if (!gate.allowed) {
      log()?.warn("harness dispatch refused", { code: gate.code, profile: options.profile, },);
      if (gate.code === FILE_COMMAND_REFUSAL_CODE) {
        throw new HarnessDispatchError(FILE_COMMAND_REFUSAL_CODE, gate.message,);
      }

      throw new HarnessDispatchError(gate.code, gate.message,);
    }

    return { liveRole, gate, thread: thread?.ok ? thread : undefined, };
  },);
}

/**
 * Run one harness turn end to end: gate, run, record, persist.
 *
 * The turn is registered as a live turn keyed by its turn id for the whole
 * dispatch (TASK-harness-turn-cancel), so the cancel route can signal the
 * exact adapter sessions behind it through the shared in-flight entry; the
 * entry is unregistered when the turn settles, whatever the outcome.
 * @param options - the gated profile, the prompt, and the chat binding
 * @returns the finished turn and the assistant row it landed in
 * @throws {HarnessDispatchError} when the gate refuses or the turn fails.
 */
export async function dispatchHarnessTurn(
  options: DispatchHarnessTurnOptions,
): Promise<DispatchHarnessTurnOutcome> {
  const turnId = options.turnKey ?? randomUUID();
  let handle: LiveHarnessTurn | undefined;
  const { turn, unregister, } = registerLiveHarnessTurn({
    turnId,
    chatId: options.chatId,
    userId: options.userId,
    actorId: options.actorId,
    profile: options.profile ?? "default",
    // Shared-connection fallback: only the selector-resolved profile names
    // an adapter this turn may cancel (never a sibling turn on a guess).
    cancelShared: async () => {
      const profile = handle?.resolvedProfile;
      if (profile !== undefined) { await options.runtime.registry.connection(profile,)?.cancel(); }
    },
  },);

  handle = turn;
  try {
    return await runHarnessDispatch({
      ...options,
      turnKey: turnId,
      runtime: {
        ...options.runtime,
        factory: wrapFactoryForLiveTurn(turn, options.runtime.factory,),
      },
    },);
  } finally {
    unregister();
  }
}

/** The dispatch body behind the live-turn registration above. */
async function runHarnessDispatch(
  options: DispatchHarnessTurnOptions,
): Promise<DispatchHarnessTurnOutcome> {
  // Admission (live role, thread binding and gate) runs in one serialized
  // transaction; the turn below runs only on an allowed gate.
  const { gate, thread, } = await admitHarnessTurn(options,);

  // Identity of the turn is fixed before any resolution so an early refusal
  // is still recorded as a run outcome (event, exec log, harness_runs mirror).
  const turnKey = options.turnKey ?? randomUUID();
  const run = {
    taskType: toHarnessTaskType(HARNESS_TASK_TYPE,),
    task: options.prompt.replace(/\s+/g, " ",).trim().slice(0, 200,),
    turnId: turnKey,
    worktreeRef: options.worktreeRef,
  };

  const startedAt = Date.now();

  // Record a refused turn through the same failure path as a selector error,
  // then hand back the typed refusal to throw.
  const failTurn = async (error: unknown,): Promise<HarnessDispatchError> => {
    const failure = toHarnessDispatchError(error,);
    const durationMs = Date.now() - startedAt;
    void record(options.database, {
      eventType: "harness.turn.failed",
      sessionId: turnKey,
      userId: options.userId,
      chatId: options.chatId,
      data: { code: failure.code, durationMs, profile: options.profile ?? null, },
    },);

    const failRecord = buildRunRecord({
      ...run,
      // No selector resolution on failure: never stamp the caller's alias.
      profile: "unresolved",
      model: "",
      runMs: durationMs,
      result: "error",
      error: failure.message,
    },);

    appendExecLog(failRecord,);
    await recordHarnessRunAndCall(options.database, failRecord, {
      chatId: options.chatId,
      actorId: options.actorId ?? null,
    },);

    return failure;
  };

  // A persona reference renders its voice into the prompt the model sees, so
  // it is resolved BEFORE the injection scan and scanned together with the
  // caller text (the scan runs once on the fully assembled prompt below).
  let personaVoice = "";
  if (options.personaId !== undefined) {
    const persona = await resolvePersonaVoice(options.database, options.personaId, options.userId,);
    if (!persona.ok) {
      throw await failTurn(new HarnessDispatchError("turn_failed", persona.message,),);
    }

    personaVoice = persona.block;
  }

  // The queue row supplies only a canonical ref. The server re-resolves it
  // here with an internal-service principal attributed to the requester, so
  // a stale row or a tampered root cannot widen the execution directory.
  let worktreeRoot: string | undefined;
  if (options.worktreeRef !== undefined && options.worktreeRef !== "") {
    const resolved = await resolveTurnWorktreeRoot({
      principal: { kind: principalKind("internal-service",), userId: options.userId, },
      worktreeRef: options.worktreeRef,
      repoRoot: options.repoRoot ?? process.cwd(),
    },);

    if (!resolved.ok) {
      throw new HarnessDispatchError("turn_failed", `worktree refused (${resolved.code}): ${resolved.message}`,);
    }

    worktreeRoot = resolved.root;
    if (options.worktreeRoot !== undefined && options.worktreeRoot !== worktreeRoot) {
      throw new HarnessDispatchError("turn_failed", "the worktree root does not match the resolved ref",);
    }
  } else if (options.worktreeRoot !== undefined) {
    throw new HarnessDispatchError("turn_failed", "a worktree root requires a canonical worktree ref",);
  }

  // Alias admission is resolved before any turn executes. An approved alias
  // releases the explicit-model pin; the candidate the selector then picks
  // still has to satisfy the gate or the turn fails with `alias_denied`.
  const aliases = await loadAliasRegistry(options.database,);
  const requestedProfile = options.profile && options.profile !== "default"
    ? options.profile
    : gate.profile?.name ?? null;

  const requestedIdentity = options.requestedModel && requestedProfile
    ? modelIdentity(options.requestedModel, requestedProfile, options.runtime.registry,)
    : null;

  const approvedAlias = requestedIdentity ? aliases.resolve(requestedIdentity,) : null;

  const requirement: TurnRequirement = {
    taskType: HARNESS_TASK_TYPE,
    turnId: turnKey,
    needsCapabilities: [],
    // Pinned keeps the gate-cleared profile; unpinned omits the field so the
    // selector runs its existing failover order.
    ...(gate.unpinned ? {} : { profile: gate.profile.name, }),
    ...(options.tier ? { preferredTier: options.tier, } : {}),
    ...(options.requestedModel && !approvedAlias ? { model: options.requestedModel, } : {}),
    ...(options.effort !== undefined ? { effort: options.effort, } : {}),
    ...(options.priority !== undefined ? { priority: options.priority, } : {}),
    ...(worktreeRoot ? { worktreeRoot, } : {}),
  };

  // Turn-start recall: prior run summaries for this chat prefix the prompt.
  // Chat binding is the isolation boundary (harness scope provision).
  const recalled = await recallHarnessMemories(options.database, options.actorId, options.chatId,);
  const prefix = compactHarnessRecallPrefix(
    buildHarnessMemoryPrefix(recalled,),
    HARNESS_RECALL_PREFIX_TOKENS,
  );

  const jobSection = await buildHarnessJobLedgerSection(
    options.jobLedgerReader ?? createHarnessRunsJobLedgerReader(options.database,),
    { actorId: options.actorId, chatId: options.chatId, },
  );

  const prompt = [jobSection, prefix, personaVoice, options.prompt,].filter(Boolean,).join("\n",);

  // The FULL prompt is what reaches the model: persona voice, recalled memory
  // prefix and job-ledger section are all assembled above, so the deterministic
  // injection scan runs once over every section. Nothing may bypass it:
  // persisted summaries are untrusted text just like the caller's prompt.
  const injection = detectInjectionSignals(prompt,);
  if (injection.score >= PROMPT_INJECTION_BLOCK_SCAN_SCORE) {
    log()?.warn("harness dispatch refused", {
      code: "prompt_injection_blocked",
      score: injection.score,
      signals: injection.signals,
    },);

    throw await failTurn(
      new HarnessDispatchError(
        "prompt_injection_blocked",
        `Prompt matched injection signals (${
          injection.signals.join(", ",)
        }) — rephrase without instruction-override patterns`,
      ),
    );
  }

  // The gate allowed the turn, so — and only now — the thread's own keys are
  // materialized as 0600 files inside the thread dir, and its auth HOME is
  // carved out inside the same dir. Both are PATHS; no secret VALUE rides.
  let mount;
  let authEnv: Record<string, string> = {};
  if (gate.thread) {
    // One account per (thread, profile). Unpinned turns get the `default`
    // scope; there is no global or shared account.
    const auth = resolveHarnessAuthScope(
      gate.thread.principal.root,
      gate.profile?.name ?? "default",
    );

    if (!auth.ok) {
      throw new HarnessDispatchError(
        "turn_failed",
        `the thread's auth scope was refused (${auth.code}): ${auth.message}`,
      );
    }

    try {
      mount = await mountThreadSecrets({
        root: gate.thread.principal.root,
        secrets: thread?.ok ? thread.keys : {},
      },);
    } catch (error) {
      throw new HarnessDispatchError(
        "turn_failed",
        `the thread's secret mount could not be created: ${asError(error,).message}`,
      );
    }

    try {
      await mountAuthStoreDir(auth.home,);
    } catch (error) {
      throw new HarnessDispatchError(
        "turn_failed",
        `the thread's auth dir could not be created: ${asError(error,).message}`,
      );
    }

    authEnv = harnessAuthScopeEnv(auth,);
  }

  // The thread's spawn scope: the thread dir (the child's cwd and the FS
  // bridge root), the mount and auth PATHS, and the thread's subject. A secret
  // VALUE never rides it. `jsonrpc-process.ts` merges this env ON TOP of
  // minimalChildEnv()'s inherited HOME, so the host account is replaced.
  const scope = gate.thread && mount
    ? {
      threadId: gate.thread.principal.id,
      userId: gate.thread.principal.userId,
      root: gate.thread.principal.root,
      env: {
        ...threadSecretMountEnv(mount,),
        ...authEnv,
        [HARNESS_THREAD_ID_ENV]: gate.thread.principal.id,
      },
    }
    : undefined;

  // Metadata only: no prompt text, tool arguments or credential values.
  void record(options.database, {
    eventType: "harness.turn.started",
    sessionId: turnKey,
    userId: options.userId,
    chatId: options.chatId,
    data: {
      taskType: HARNESS_TASK_TYPE,
      profile: options.profile ?? null,
      tier: options.tier ?? null,
      requestedModel: options.requestedModel ?? null,
    },
  },);

  // The turn id a Stop action cancels by rides the live stream before the
  // prompt runs; no buffer means the persisted rows carry the turn instead.
  pushHarnessFrame(options.chatId, harnessTurnStartedFrame(turnKey,),);

  // Set for the chosen candidate: counts one ACP child request against the
  // same session budget the turn itself was admitted under. Shared probed
  // connections stay uncounted: their child spawns during the probe, so
  // server-request handlers run in the probe's async context, not this
  // turn's (jsonrpc-process.ts:326,401) - a late-bound counter cannot
  // attribute them to a turn.
  let countAcpRequest: ((tool: string,) => string | null) | undefined;
  // One `harness_turn` unit per dispatch: the selector authorizes every
  // candidate it ATTEMPTS, so a retry/failed-over selection must not charge
  // the same turn again.
  let turnCharged = false;
  let attributed: AttributedTurn;
  try {
    attributed = await options.runtime.selector.runTurn(
      requirement,
      prompt,
      options.runtime.factory,
      {
        ...(scope ? { connection: "thread", scope, } as const : { connection: "shared", } as const),
        // One budget unit per client-side request the ACP child makes.
        countRequest: (tool,) => countAcpRequest?.(tool,) ?? null,
        // Called for every candidate the selector ATTEMPTS, before its adapter
        // runs. The turn is charged once (first attempt); later attempts only
        // re-read the candidate provider limits.
        authorizeCandidate: async (candidate,) => {
          noteLiveTurnProfile(turnKey, candidate.profile,);
          // A cancel that landed before this candidate was attempted (the
          // pre-adapter window) stops the rotation instead of spending
          // another profile on a turn the caller already stopped.
          if (liveTurnAborted(turnKey,)) {
            throw new HarnessDispatchError("turn_failed", "harness turn cancelled by caller",);
          }

          // Per-session budget for the turn's tool work: the in-memory
          // counters (calls/repeats) plus the ACP profile's ledger limits.
          // Selection already denies an over-limit profile; this enforces the
          // session layer across turns. The turn itself is charged ONCE per
          // dispatch (first attempted candidate); a retry/failover only
          // re-reads the provider limits, which the ledger can have moved.
          const limits = options.runtime.registry.config(candidate.profile,)?.limits;
          const budget = options.budget ?? turnBudgetFor(options.runtime.ledger,);
          const sessionKey = `${options.userId ?? "anonymous"}:${options.chatId}`;
          if (!turnCharged) {
            turnCharged = true;
            const budgetVerdict = budget.check(sessionKey, {
              tool: "harness_turn",
              args: [turnKey,],
              countRepeats: false,
              provider: { profile: candidate.profile, limits, },
            },);

            if (budgetVerdict.status === "budget_exceeded" && budgetVerdict.hard) {
              throw new HarnessDispatchError(
                "budget_exceeded",
                `budget exceeded (${budgetVerdict.limit}): ${budgetVerdict.detail}`,
              );
            }
          } else {
            // Same refusal shape as the counted path, without spending a unit.
            const failure = providerLimitFailure(options.runtime.ledger, {
              profile: candidate.profile,
              limits,
            },);

            if (failure !== null) {
              throw new HarnessDispatchError("budget_exceeded", `budget exceeded (provider): ${failure}`,);
            }
          }

          // The ACP child's fs/terminal asks are budget units too: one per
          // request, in the same session bucket and against the current
          // candidate's profile limits. A hard stop returns a detail the
          // handlers turn into a structured `budget_exceeded` JSON-RPC refusal.
          countAcpRequest = (tool,) => {
            const verdict = budget.check(sessionKey, {
              tool,
              args: [turnKey,],
              countRepeats: false,
              provider: { profile: candidate.profile, limits, },
            },);

            return verdict.status === "budget_exceeded" && verdict.hard
              ? `${verdict.limit}: ${verdict.detail}`
              : null;
          };

          const candidateId = modelIdentity(candidate.model, candidate.profile, options.runtime.registry,);
          const verdict = admitAliasDispatch(aliases, {
            requested: requestedIdentity ?? candidateId,
            candidate: candidateId,
            candidateCost: publishedCostClass(candidate.model,),
            now: new Date().toISOString(),
          },);

          if (!verdict.admitted) {
            throw new HarnessDispatchError("alias_denied", verdict.reason,);
          }
        },
      },
    );
  } catch (error) {
    throw await failTurn(error,);
  }

  // Exec-log attribution: the profile the selector resolved, never the
  // caller's name (which may be the `default` alias).
  const { result, } = attributed;
  const durationMs = Date.now() - startedAt;
  void record(options.database, {
    eventType: result.stopReason === "cancelled" ? "harness.turn.cancelled" : "harness.turn.completed",
    sessionId: turnKey,
    userId: options.userId,
    chatId: options.chatId,
    data: {
      durationMs,
      stopReason: result.stopReason.slice(0, 64,),
      profile: attributed.profile,
      tier: attributed.tier,
      model: attributed.model,
      inputTokens: result.usage?.inputTokens ?? 0,
      outputTokens: result.usage?.outputTokens ?? 0,
      totalTokens: result.usage?.totalTokens ?? 0,
      costUsd: result.costUsd,
      acpSessionId: hashId(result.acpSessionId,),
    },
  },);

  const okRecord = buildRunRecord({
    ...run,
    model: attributed.model,
    runMs: durationMs,
    result: "ok",
    usage: result.usage
      ? { promptTokens: result.usage.inputTokens, completionTokens: result.usage.outputTokens, }
      : undefined,
    tools: result.transcript.toolCalls.map((call,) => call.name),
    profile: attributed.profile,
    flavor: options.runtime.registry.config(attributed.profile,)?.harness ?? DEFAULT_HARNESS_FLAVOR,
    tier: attributed.tier,
    acpSessionId: result.acpSessionId,
    msg: result.stopReason,
  },);

  appendExecLog(okRecord,);
  await recordHarnessRunAndCall(options.database, okRecord, {
    chatId: options.chatId,
    actorId: options.actorId ?? null,
  },);

  // Embed the run summary for the next turn in this chat. Best-effort:
  // a memory write never fails the turn it summarizes.
  await storeHarnessRunSummary(options.database, options.actorId, options.chatId, okRecord,);

  const sink = createHarnessTurnSink({
    database: options.database,
    chatId: options.chatId,
    actorId: options.actorId,
    profile: attributed.profile,
  },);

  const persisted = await sink.onTurnResolved(result, turnKey,);

  return { turn: attributed, messageId: persisted.assistantMessageId, };
}
