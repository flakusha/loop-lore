// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 319
// Cohesive harness turn dispatcher: gate, recall, select, record and persist are one flow.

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

import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import { compactHarnessRecallPrefix, } from "../../assistant/prompt-budget";
import type { DB, } from "../../db/schema";
import { type TaskType, toHarnessTaskType, } from "../../generation/routing/task-signal";
import { appendExecLog, } from "../../harness/exec-log";
import { buildRunRecord, recordExecRun, } from "../../harness/exec-recorder";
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
import { isAdminRole, resolveUserRole, } from "../../users/roles";
import { detectInjectionSignals, PROMPT_INJECTION_BLOCK_SCAN_SCORE, } from "../../validation/prompt-injection";
import { HarnessAuthRequiredError, } from "./adapter-types";
import { getHarnessAdminFileConfig, } from "./admin-settings";
import { harnessAuthScopeEnv, resolveHarnessAuthScope, } from "./harness-auth-scope";
import { assertHarnessExecution, } from "./isolation-gate";
import { publishedCost, } from "./model-discovery";
import type { ProfileRegistry, } from "./profile-registry";
import { type AttributedTurn, type TurnRequirement, } from "./profile-selector";
import { resolveTurnWorktreeRoot, } from "./repo-access/principal-scope";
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


// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 319
// Cohesive harness turn dispatcher: gate, recall, select, record and persist are one flow.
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
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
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

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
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
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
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


// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 319
// Cohesive harness turn dispatcher: gate, recall, select, record and persist are one flow.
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
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 319
// Cohesive harness turn dispatcher: gate, recall, select, record and persist are one flow.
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
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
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
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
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
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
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

/** Why a dispatch was refused. Machine-readable, never a thrown string. */
export type HarnessDispatchCode =
  | "harness_disabled"
  | "role_denied"
  | "profile_unknown"
  | "prompt_injection_blocked"
  | "auth_required"
  | "turn_failed";

/** Alias gate refusal; kept out of the queue-row enum vocabulary. */
export type AliasDeniedCode = "alias_denied";

/** A refused dispatch. */
export class HarnessDispatchError<
  Code extends HarnessDispatchCode | AliasDeniedCode = HarnessDispatchCode,
> extends Error {
  /** Machine-readable reason. */
  readonly code: Code;

  /**
   * @param code - why the dispatch was refused
   * @param message - human-readable detail
   */
  constructor(code: Code, message: string,) {
    super(message,);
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
    : new HarnessDispatchError("turn_failed", (error as Error).message,);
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
  /** The authenticated user the execution is attributed to. */
  userId: string | null;
  /**
   * Exact profile name to pin. Omit, pass empty, or pass `default` to let the
   * selector's failover order pick a gated profile at run time.
   */
  profile?: string;
  /** The prompt the harness works on. */
  prompt: string;
  /** Requested model from the queued row; admission still applies every gate. */
  requestedModel?: string;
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
}

/** What one dispatch produced. */
export interface DispatchHarnessTurnOutcome {
  /** The finished turn, attributed to its profile, tier and model. */
  turn: AttributedTurn;
  /** The assistant row the turn landed in. */
  messageId: string;
}

/**
 * Run one harness turn end to end: gate, run, record, persist.
 * @param options - the gated profile, the prompt, and the chat binding
 * @returns the finished turn and the assistant row it landed in
 * @throws {HarnessDispatchError} when the gate refuses or the turn fails.
 */
export async function dispatchHarnessTurn(
  options: DispatchHarnessTurnOptions,
): Promise<DispatchHarnessTurnOutcome> {
  // The live role is resolved here, immediately before admission, the way the
  // HTTP layer does — never from the caller-presented `role`. A demotion
  // between enqueue (or any earlier check) and this line fails closed below
  // instead of executing at the old role.
  const liveRole = await resolveUserRole(options.database, options.userId,);
  // A NON-admin caller runs under a THREAD binding: a server-resolved
  // principal (one user, one chat, one actor) plus the thread user's own
  // provider keys. The admin path is untouched — it never resolves a thread
  // and never sees a mount. Nothing is written to disk here: the mount is
  // materialized only once the gate below has allowed the turn.
  const thread = isAdminRole(liveRole,)
    ? undefined
    : await resolveThreadBinding({
      database: options.database,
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
    throw new HarnessDispatchError(gate.code, gate.message,);
  }

  // The prompt is user text about to drive an external process: the
  // deterministic injection scan refuses hard at the block score (no aux-LLM
  // confirm is available at this seam — fail closed).
  const injection = detectInjectionSignals(options.prompt,);
  if (injection.score >= PROMPT_INJECTION_BLOCK_SCAN_SCORE) {
    log()?.warn("harness dispatch refused", {
      code: "prompt_injection_blocked",
      score: injection.score,
      signals: injection.signals,
    },);

    throw new HarnessDispatchError(
      "prompt_injection_blocked",
      `Prompt matched injection signals (${
        injection.signals.join(", ",)
      }) — rephrase without instruction-override patterns`,
    );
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

// hint: Logic changed on both sides. Requires understanding intent of each change.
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

  const turnKey = options.turnKey ?? randomUUID();
  const requirement: TurnRequirement = {
    taskType: HARNESS_TASK_TYPE,
    turnId: turnKey,
    needsCapabilities: [],
    // Pinned keeps the gate-cleared profile; unpinned omits the field so the
    // selector runs its existing failover order.
    ...(gate.unpinned ? {} : { profile: gate.profile.name, }),
    ...(options.tier ? { preferredTier: options.tier, } : {}),
    ...(options.requestedModel && !approvedAlias ? { model: options.requestedModel, } : {}),
    ...(options.priority !== undefined ? { priority: options.priority, } : {}),
    ...(worktreeRoot ? { worktreeRoot, } : {}),
  };

  const run = {
    taskType: toHarnessTaskType(HARNESS_TASK_TYPE,),
    task: options.prompt.replace(/\s+/g, " ",).trim().slice(0, 200,),
    turnId: turnKey,
    worktreeRef: options.worktreeRef,
  };

  // Turn-start recall: prior run summaries for this chat prefix the prompt.
  // Chat binding is the isolation boundary (harness scope provision).
  const recalled = await recallHarnessMemories(options.database, options.actorId, options.chatId,);
  const prefix = compactHarnessRecallPrefix(
    buildHarnessMemoryPrefix(recalled,),
    HARNESS_RECALL_PREFIX_TOKENS,
  );

  const prompt = prefix ? `${prefix}\n${options.prompt}` : options.prompt;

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
        `the thread's secret mount could not be created: ${(error as Error).message}`,
      );
    }

    try {
      await mountAuthStoreDir(auth.home,);
    } catch (error) {
      throw new HarnessDispatchError(
        "turn_failed",
        `the thread's auth dir could not be created: ${(error as Error).message}`,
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

  const startedAt = Date.now();
  let attributed: AttributedTurn;
  try {
    attributed = await options.runtime.selector.runTurn(
      requirement,
      prompt,
      options.runtime.factory,
      {
        ...(scope ? { connection: "thread", scope, } as const : { connection: "shared", } as const),
        // Called for the candidate actually chosen, before any adapter runs.
        authorizeCandidate: async (candidate,) => {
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
    const failure = toHarnessDispatchError(error,);
    recordExecRun({
      ...run,
      // No selector resolution on failure: never stamp the caller's alias.
      profile: "unresolved",
      model: "",
      runMs: Date.now() - startedAt,
      result: "error",
      error: failure.message,
    },);

    throw failure;
  }

  // Exec-log attribution: the profile the selector resolved, never the
  // caller's name (which may be the `default` alias).
  const { result, } = attributed;
  const okRecord = buildRunRecord({
    ...run,
    model: attributed.model,
    runMs: Date.now() - startedAt,
    result: "ok",
    usage: result.usage
      ? { promptTokens: result.usage.inputTokens, completionTokens: result.usage.outputTokens, }
      : undefined,
    tools: result.transcript.toolCalls.map((call,) => call.name),
    profile: attributed.profile,
    tier: attributed.tier,
    acpSessionId: result.acpSessionId,
    msg: result.stopReason,
  },);

  appendExecLog(okRecord,);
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
