// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 328

/**
 * runtime.ts — the composition root for the outbound ACP stack
 * (TASK-acp-composition-root-wiring).
 *
 * Constructs the harness runtime exactly once, at server boot:
 * ProfileRegistry (one flavor-resolved adapter connection per profile),
 * ProfileSelector (ordered admission), UsageLedger (rolling rpm/token
 * windows), ProfileBreaker (per-profile circuit state) and PermissionQueue
 * (the approval-flow surface; asks the policy engine cannot auto-allow park
 * there for a human decision through the admin routes). Before this
 * module the whole outbound client layer was constructed only in tests
 * (review G1) — dead code at runtime.
 *
 * Posture: `harness.acp.enabled` gates composition (file config; the
 * default is disabled — nothing is composed and getHarnessRuntime() reads
 * null). After boot the EFFECTIVE admin-settings view governs: the
 * selector's master-switch + acknowledgement checks and the isolation
 * gate's spawn gate read getHarnessAdminSettings()
 * (BUG-admin-settings-overrides-never-reach-the-harness-dispatch-gu), so a
 * UI toggle suppresses selection and spawn without a restart. The runtime
 * composes from the boot-time config snapshot, the same object
 * initHarnessAdminSettings() seeds the admin settings store's file layer
 * from; file-config edits still take effect on restart.
 *
 * Consumers (dispatch paths, future route surfaces) obtain the stack via
 * getHarnessRuntime() and MUST null-check: null means the stack was never
 * composed. Spawn paths still pass through assertHarnessExecution with
 * HarnessRuntime.acp as the config input.
 */

import type { Kysely, } from "kysely";
import { open, writeFile, } from "node:fs/promises";
import { resolve, } from "node:path";
import type { HarnessAcpConfig, } from "../../config/schema/harness";
import type { DB, } from "../../db/schema";
import { PathOutsideScopeError, resolveWithinScope, } from "../../harness/worktree-scope";
import { getChildLogger, } from "../../logger";
import { loadGradingBoardScores, } from "../../models/grading-routing";
import type { GradingCharacteristicRow, } from "../../models/grading-shadow";
import { jsonStringifyOr, } from "../../utils";
import { type HarnessAdapterFactory, } from "./adapter-types";
import { isSecretBasename, } from "./env-scrub";
import { resolveAdapterFactory, } from "./flavor-factories";
import { JsonRpcRequestError, } from "./jsonrpc-process";
import { PermissionQueue, type PermissionRespondable, } from "./permission-queue";
import { ProfileBreaker, } from "./profile-breaker";
import { ProfileRegistry, } from "./profile-registry";
import { ProfileSelector, } from "./profile-selector";
import { UsageLedger, } from "./usage-ledger";

/** Logger; null-safe — composition happens beside boot. */
const log = (): ReturnType<typeof getChildLogger> | null => getChildLogger("harness-acp",);

/** The composed outbound ACP stack, shared by every consumer of the process. */
export interface HarnessRuntime {
  /** The `harness.acp` snapshot the runtime was composed from (spawn-gate input). */
  readonly acp: HarnessAcpConfig;
  /** Probed profile registry (one adapter connection per profile). */
  readonly registry: ProfileRegistry;
  /** Ordered admission over the probed profiles. */
  readonly selector: ProfileSelector;
  /** Rolling rpm/token usage windows. */
  readonly ledger: UsageLedger;
  /** Per-profile circuit breakers. */
  readonly breaker: ProfileBreaker;
  /** Permission asks awaiting a human decision (the approval-flow surface). */
  readonly permissions: PermissionQueue;
  /**
   * The composed adapter factory — the queue-wrapped one, so a connection it
   * opens still reports its permission asks into {@link permissions}. A caller
   * that runs a turn outside the registry's own connections passes this, never
   * a bare factory (that would route asks around the queue).
   */
  readonly factory: HarnessAdapterFactory;
}

/** Options for createHarnessRuntime. */
export interface CreateHarnessRuntimeOptions {
  /** The `harness.acp` sub-config; callers gate on `enabled` (init does). */
  acp: HarnessAcpConfig;
  /** Adapter factory override; tests inject fakes, production resolves per-profile flavor. */
  factory?: HarnessAdapterFactory;
  /** Injected shadow-grading catalog; advisory only, applied when the flag is on. */
  characteristics?: readonly GradingCharacteristicRow[];
  /** Explicit opt-in for the advisory tie-break; off by default. */
  characteristicTieBreak?: boolean;
}

/**
 * Build the production adapter factory: resolves each profile's own
 * `harness` flavor through resolveAdapterFactory, so a mixed profile list
 * gets the right adapter per profile. Exported for tests (adapter
 * constructors are lazy — no spawn until the first adapter call).
 * @param acp - the profiles to resolve flavors against
 * @returns the flavor-dispatching factory.
 */
export function harnessAdapterFactoryFor(acp: HarnessAcpConfig,): HarnessAdapterFactory {
  return (profile, command, options,) => {
    const configured = acp.profiles.find((p,) => p.name === profile);
    if (!configured) {
      throw new Error(`no harness profile named "${profile}" — adapter factory cannot resolve its flavor`,);
    }

    return resolveAdapterFactory(configured.harness,)(profile, command, options,);
  };
}

/** The most bytes one `fs/read_text_file` answer carries. */
const MAX_READ_BYTES = 1024 * 1024;

/**
 * Read a file for an agent's `fs/read_text_file` ask, confined to the
 * profile's sandbox root. The path is resolved against that root and checked
 * with the scope guard the repo-access tier delegates to
 * (`worktree-scope.ts`), so a traversal or an escaping symlink is refused.
 * A raw filesystem error never reaches the agent — the refusal is a typed
 * JSON-RPC error.
 *
 * The read is NOT routed through the permission queue: ACP models the fs
 * bridge as a CLIENT capability — `fs/read_text_file` exists only when the
 * client advertises `fs.readTextFile` (vendored v1 schema,
 * `ReadTextFileRequest`) and its request carries no permission payload —
 * while `session/request_permission` is the permission surface for TOOL
 * CALLS (its request carries a required `toolCall` and an option list). The
 * spec gives a file read no ask, so the bridge answers it directly and
 * confines it to the very root the asks are judged against.
 * @param root - the sandbox root the read is confined to
 * @param path - the path the agent asked for
 * @returns the file's text
 * @throws {JsonRpcRequestError} when the path escapes the root, names a secret
 *   file, is over the 1 MiB read cap, or the read fails
 */
export async function readSandboxedText(root: string, path: string,): Promise<string> {
  if (isSecretBasename(path,)) {
    log()?.warn("harness fs read refused — secret file basename", { root, path, },);
    throw new JsonRpcRequestError("the requested file is a secret file and cannot be read", -32000,);
  }

  let resolved: string;
  try {
    resolved = await resolveWithinScope(root, path,);
  } catch (error) {
    const outside = error instanceof PathOutsideScopeError;
    log()?.warn(
      outside
        ? "harness fs read refused — path outside the sandbox root"
        : "harness fs read refused — sandbox root unusable",
      { root, path, },
    );

    throw new JsonRpcRequestError(
      outside ? "path is outside the sandbox root" : "the sandbox root could not be resolved",
      -32000,
    );
  }

  // ponytail: recheck narrows the symlink TOCTOU window; full closure needs
  // openat2(RESOLVE_BENEATH) at the open call, not a pre-open path check.
  try {
    resolved = await resolveWithinScope(root, resolved,);
  } catch {
    throw new JsonRpcRequestError("the sandbox root could not be re-resolved", -32000,);
  }

  if (isSecretBasename(resolved,)) {
    log()?.warn("harness fs read refused — resolved path is a secret file", { root, resolved, },);
    throw new JsonRpcRequestError("the resolved file is a secret file and cannot be read", -32000,);
  }

  try {
    // A silent 1 MiB slice would hand the agent a truncated file that looks
    // complete; refuse oversized reads so the agent can narrow its request.
    const handle = await open(resolved, "r",);
    try {
      const { size, } = await handle.stat();
      if (size > MAX_READ_BYTES) {
        throw new JsonRpcRequestError(
          `the requested file is ${size} bytes, over the ${MAX_READ_BYTES}-byte fs/read_text_file limit`,
          -32000,
        );
      }

      const buffer = Buffer.alloc(MAX_READ_BYTES,);
      const { bytesRead, } = await handle.read(buffer, 0, MAX_READ_BYTES, 0,);
      return buffer.toString("utf8", 0, bytesRead,);
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error instanceof JsonRpcRequestError) { throw error; }
    log()?.warn("harness fs read failed", { root, path, },);
    throw new JsonRpcRequestError("the requested file could not be read", -32000,);
  }
}

/**
 * Write a file for an agent's `fs/write_text_file` ask, confined to the
 * profile's sandbox root — the same scope guard as the read bridge
 * (`resolveWithinScope`), so a traversal or an escaping symlink is refused
 * and a raw filesystem error never reaches the agent.
 *
 * Like the read bridge, the write is NOT routed through the permission
 * queue: the spec gives a file write no ask, so the bridge answers it
 * directly and confines it to the very root the asks are judged against.
 * @param root - the sandbox root the write is confined to
 * @param path - the path the agent asked for
 * @param content - the text to write
 * @throws {JsonRpcRequestError} when the path escapes the root, names a secret file, or the write fails
 */
export async function writeSandboxedText(root: string, path: string, content: string,): Promise<void> {
  if (isSecretBasename(path,)) {
    log()?.warn("harness fs write refused — secret file basename", { root, path, },);
    throw new JsonRpcRequestError("the requested file is a secret file and cannot be written", -32000,);
  }

  let resolved: string;
  try {
    resolved = await resolveWithinScope(root, path,);
  } catch (error) {
    const outside = error instanceof PathOutsideScopeError;
    log()?.warn(
      outside
        ? "harness fs write refused — path outside the sandbox root"
        : "harness fs write refused — sandbox root unusable",
      { root, path, },
    );

    throw new JsonRpcRequestError(
      outside ? "path is outside the sandbox root" : "the sandbox root could not be resolved",
      -32000,
    );
  }

  // ponytail: recheck narrows the symlink TOCTOU window; full closure needs
  // openat2(RESOLVE_BENEATH) at the write call, not a pre-open path check.
  try {
    resolved = await resolveWithinScope(root, resolved,);
  } catch {
    throw new JsonRpcRequestError("the sandbox root could not be re-resolved", -32000,);
  }

  if (isSecretBasename(resolved,)) {
    log()?.warn("harness fs write refused — resolved path is a secret file", { root, resolved, },);
    throw new JsonRpcRequestError("the resolved file is a secret file and cannot be written", -32000,);
  }

  try {
    await writeFile(resolved, content, "utf8",);
  } catch {
    log()?.warn("harness fs write failed", { root, path, },);
    throw new JsonRpcRequestError("the requested file could not be written", -32000,);
  }
}

/**
 * The configured sandbox root for one profile, resolved absolute. Absent =
 * undefined, so the caller keeps its own default (the connection cwd, then
 * the process cwd) — the knob only overrides the root when set.
 * @param acp - the `harness.acp` snapshot
 * @param profile - the profile name
 * @returns the resolved root, or undefined when the profile configures none.
 */
function sandboxRootFor(acp: HarnessAcpConfig, profile: string,): string | undefined {
  const configured = acp.profiles.find((p,) => p.name === profile)?.sandboxRoot;
  return configured === undefined ? undefined : resolve(configured,);
}

/**
 * Compose the runtime: registry + ledger + breaker + selector sharing
 * instances — the selector holds THE registry/ledger/breaker, never copies,
 * and the breaker reads its thresholds through the registry's health config.
 * The permission queue rides the same registry: the composed factory wraps
 * the caller's (or the production flavor-resolving one) so every adapter
 * connection reports asks into the queue and withdrawals out of it. The
 * sandbox root an ask is judged against is the profile's configured
 * `sandboxRoot` when it has one (resolved absolute), else the connection's
 * own cwd (session/new cwd); production profiles pass none, so that is
 * `process.cwd()` — the same default the adapter hands to session/new.
 * A configured root also becomes the adapter's cwd, so the agent works in
 * the very directory its asks are judged against, and it confines the
 * `fs/read_text_file` and `fs/write_text_file` bridges — the advertised
 * capabilities are backed by real handlers, not by bridges that answer
 * "unsupported". With no configured
 * root the bridge therefore serves the PROCESS cwd: the very directory the
 * permission asks are judged against, so the bridge never reaches further
 * than the permission surface does.
 * @param options - config snapshot + optional factory override
 * @returns the composed runtime.
 */
export function createHarnessRuntime(options: CreateHarnessRuntimeOptions,): HarnessRuntime {
  const baseFactory = options.factory ?? harnessAdapterFactoryFor(options.acp,);
  // Late-bound: the queue resolves decisions through the registry while the
  // registry is constructed with a factory that reports into the queue.
  let registry: ProfileRegistry | undefined;
  // The THREAD adapters a turn opened, keyed by profile+thread: a thread's ask
  // is answered on the thread's OWN child, never on the shared per-profile
  // connection (which belongs to another principal).
  const threadAdapters = new Map<string, PermissionRespondable>();
  const permissions = new PermissionQueue({
    connection: (profile, threadId,) =>
      threadId === undefined
        ? registry?.connection(profile,)
        : threadAdapters.get(jsonStringifyOr([profile, threadId,],),),
  },);

  const queueFactory: HarnessAdapterFactory = async (profile, command, opts,) => {
    const configured = sandboxRootFor(options.acp, profile,);
    // A THREAD's FS root is its thread dir: the thread scope wins over
    // everything else, so a thread never works in (and is never judged
    // against) a directory another principal owns. Otherwise a per-turn
    // worktree root (passed as cwd by the selector) wins over the static
    // profile knob; every knob below reads this ONE resolved root.
    const thread = opts?.thread;
    const threadRoot = thread?.root;
    // The read/write bridges are confined to the SAME root the asks are
    // judged against, so the advertised `fs` capabilities are backed. ACP
    // routes no permission ask through a file read or write.
    const root = threadRoot ?? opts?.cwd ?? configured ?? process.cwd();
    const configuredProfile = options.acp.profiles.find((p,) => p.name === profile);
    const adapter = await baseFactory(profile, command, {
      ...opts,
      cwd: root,
      readTextFile: (path,) => readSandboxedText(root, path,),
      writeTextFile: (path, content,) => writeSandboxedText(root, path, content,),
      protocolVersion: configuredProfile?.protocolVersion ?? opts?.protocolVersion,
      mcpServers: configuredProfile?.mcpServers ?? opts?.mcpServers,
      // A THREAD's advertised workspace is exactly its thread dir: the admin
      // profile's extra roots would widen it past the thread's own FS root.
      additionalDirectories: thread
        ? undefined
        : configuredProfile?.additionalDirectories ?? opts?.additionalDirectories,
      mode: configuredProfile?.mode ?? opts?.mode,
      onPermissionRequest: (pending,) => {
        void permissions
          .submit({
            profile,
            pending,
            sandboxRoot: root,
            ...(thread ? { threadId: thread.threadId, ownerUserId: thread.userId, } : {}),
          },)
          .catch((error: unknown,) => {
            log()?.warn("harness permission evaluation failed", { profile, error: String(error,), },);
          },);
      },
      onPermissionWithdrawn: () => {
        // Only THIS connection's asks go: another thread's parked ask on the
        // same profile must survive.
        permissions.withdrawProfile(profile, thread?.threadId,);
      },
    },);

    if (thread) {
      const key = jsonStringifyOr([profile, thread.threadId,],);
      threadAdapters.set(key, adapter,);
      // The thread's child dies with its turn: unregister with it, so a
      // closed adapter can never answer a later ask.
      const close = adapter.close.bind(adapter,);
      adapter.close = () => {
        threadAdapters.delete(key,);
        close();
      };
    }

    return adapter;
  };

  const composed = new ProfileRegistry({
    acp: options.acp,
    factory: queueFactory,
    defaultRootFor: (profile,) => sandboxRootFor(options.acp, profile,) ?? process.cwd(),
  },);

  registry = composed;

  const ledger = new UsageLedger();
  const breaker = new ProfileBreaker((profile,) => composed.healthThresholds(profile,));
  const selector = new ProfileSelector({ registry: composed, ledger, breaker, }, {
    characteristics: options.characteristics,
    characteristicTieBreak: options.characteristicTieBreak,
  },);

  return { acp: options.acp, registry: composed, selector, ledger, breaker, permissions, factory: queueFactory, };
}

/** The boot-composed runtime; null while disabled/unconfigured or before boot. */
let runtime: HarnessRuntime | null = null;

/**
 * Compose the harness runtime for the process. Called once at boot, beside
 * initHarnessAdminSettings, from the same config snapshot. A disabled
 * `harness.acp` composes nothing — getHarnessRuntime() stays null,
 * preserving the disabled-by-default posture (no probes, no spawns).
 * @param acp - the loaded `harness.acp` config (empty section when unconfigured)
 * @param factory - adapter factory override; a dev/test seam, exactly like
 *   {@link createHarnessRuntime}'s. Production omits it.
 * @param catalog - boot-loaded advisory catalog rows and the opt-in flag;
 *   omitted (or flag off) keeps the selector's prior behavior.
 */
export function initHarnessRuntime(
  acp: HarnessAcpConfig,
  factory?: HarnessAdapterFactory,
  catalog?: Pick<CreateHarnessRuntimeOptions, "characteristics" | "characteristicTieBreak">,
): void {
  runtime = acp.enabled
    ? createHarnessRuntime({
      acp,
      factory,
      characteristics: catalog?.characteristics,
      characteristicTieBreak: catalog?.characteristicTieBreak,
    },)
    : null;
}

/**
 * The process's harness runtime, or null when the ACP integration is
 * disabled/unconfigured.
 * @returns the shared runtime instance.
 */
export function getHarnessRuntime(): HarnessRuntime | null {
  return runtime;
}

/**
 * Refresh measured grading board scores into the live selector (no-op when
 * the harness runtime is not initialized).
 * @param db - read-only query handle
 */
export async function refreshHarnessGradingScores(db: Kysely<DB>,): Promise<void> {
  const scores = await loadGradingBoardScores(db,);
  runtime?.selector.setBoardScores(scores,);
}

/**
 * Close every harness child process. Null-safe: a disabled/unconfigured
 * runtime composes nothing, so there is nothing to close. Sync — safe to
 * call from the `process.on("exit")` hard-exit guard, which cannot await.
 * Idempotent (the registry clears closed connections).
 */
export function closeHarnessRuntime(): void {
  runtime?.registry.closeAll();
}

/** Reset the composition. Dev/test only. */
export function resetHarnessRuntime(): void {
  runtime = null;
}
