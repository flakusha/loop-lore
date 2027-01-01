// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 511
// Composition root: one place wires the ACP stack; split when another subsystem is added.
// The dangling-symlink write guard adds 13 code lines (measured 498).
// The strict non-text decode guard for the fs read bridge added 14 code lines.
// The thread-scoped mcpServers guard mirrors additionalDirectories (X-13).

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
import { type FileHandle, lstat, open, realpath, } from "node:fs/promises";
import { resolve, } from "node:path";
import { loadConfig, } from "../../config/load";
import type { Config, } from "../../config/schema";
import { type HarnessAcpConfig, HarnessFsRootRequiredError, } from "../../config/schema/harness";
import { getDatabase, } from "../../db/index";
import type { DB, } from "../../db/schema";
import { PathOutsideScopeError, resolveWithinScope, } from "../../harness/worktree-scope";
import { getChildLogger, } from "../../logger";
import { principalKind, } from "../../middleware/principal-kind";
import { createRequestContext, } from "../../middleware/types";
import { loadGradingBoardScores, } from "../../models/grading-routing";
import type { GradingCharacteristicRow, } from "../../models/grading-shadow";
import { jsonStringifyOr, } from "../../utils";
import { resolveHonkboxEndpoint, } from "../honkbox/endpoint";
import { facadeContextFromRequestContext, } from "../loop-lore-facade/types";
import { type HarnessAdapterFactory, } from "./adapter-types";
import { isSecretBasename, } from "./env-scrub";
import { harnessAdapterFactoryFor, } from "./flavor-factories";
import { beneathTarget, readFdUpto, withBeneathFd, writeFdTruncated, } from "./fs-openat2";
import { JsonRpcRequestError, } from "./jsonrpc-process";
import type { McpOverAcpOptions, } from "./mcp-over-acp";
import { PermissionQueue, type PermissionRespondable, } from "./permission-queue";
import { ProfileBreaker, } from "./profile-breaker";
import { ProfileRegistry, } from "./profile-registry";
import { ProfileSelector, } from "./profile-selector";
import type { TerminalBridgeOptions, } from "./terminal-bridge";
import { UsageLedger, } from "./usage-ledger";

/** Logger; null-safe — composition happens beside boot. */
const log = (): ReturnType<typeof getChildLogger> | null => getChildLogger("harness-acp",);

/** Process deps for the default MCP context; bound on first use, never per call. */
let facadeDeps: { database: Kysely<DB>; config: Config } | null = null;

/** @returns the boot database/config for facade ops over ACP. */
function defaultFacadeDeps(): { database: Kysely<DB>; config: Config } {
  facadeDeps ??= { database: getDatabase(), config: loadConfig(), };
  return facadeDeps;
}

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
  /** MCP-over-ACP facade deps; omitted uses the thread-bound principal. */
  mcp?: McpOverAcpOptions;
  /** Terminal bridge ceilings; the root always comes from the profile. */
  terminal?: Omit<TerminalBridgeOptions, "sandboxRoot">;
}
/** The most bytes one `fs/read_text_file` answer carries. */
const MAX_READ_BYTES = 1024 * 1024;

/**
 * Descriptor-bound post-open recheck for the fs bridges: the pre-open
 * `resolveWithinScope` still races a symlink swap AT the open call, but
 * `/proc/self/fd/<fd>` names the file the descriptor ACTUALLY opened, so a
 * swap that lands outside `root` (or on a secret file) fails closed here
 * instead of being served or written. Without /proc (non-Linux) the
 * pre-open path is re-resolved instead — narrower than a pre-open-only
 * check, but not descriptor-bound — and every failure refuses.
 * @param handle - the just-opened file handle to verify
 * @param root - the sandbox root the opened file must live under
 * @param fallbackPath - the pre-open resolved path, re-checked when the
 *   descriptor itself cannot be resolved to a path
 */
async function assertHandleWithinScope(
  handle: Pick<FileHandle, "fd">,
  root: string,
  fallbackPath: string,
): Promise<void> {
  let actual: string;
  try {
    // An unlinked-but-open file resolves with a " (deleted)" suffix; strip
    // it — the descriptor is still the file the open call reached.
    actual = (await realpath(`/proc/self/fd/${handle.fd}`,)).replace(/ \(deleted\)$/, "",);
  } catch {
    actual = fallbackPath;
  }

  let confined: string;
  try {
    confined = await resolveWithinScope(root, actual,);
  } catch {
    log()?.warn("harness fs refused — opened file escaped the sandbox root", { root, },);
    throw new JsonRpcRequestError("the opened file is outside the sandbox root", -32000,);
  }

  if (isSecretBasename(confined,)) {
    log()?.warn("harness fs refused — opened file is a secret file", { root, },);
    throw new JsonRpcRequestError("the opened file is a secret file and cannot be used", -32000,);
  }
}

/**
 * Open `resolved` for a bridge write without destroying anything the
 * descriptor check might refuse: `r+` opens an existing file WITHOUT
 * truncating it, and `wx` (create-only) fails when the path already exists —
 * even through a freshly planted symlink — so a swap that wins the open-time
 * race can never truncate a victim file before it is verified. A plant
 * pointing at a missing outside path creates nothing: `wx` fails with
 * EEXIST against the planted link itself, dangling or not.
 * @param resolved - the pre-open resolved path to open for writing
 * @returns the handle; the caller verifies it before any byte is written.
 */
async function openForWrite(resolved: string,): Promise<FileHandle> {
  try {
    return await open(resolved, "r+",);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") { throw error; }
    return open(resolved, "wx",);
  }
}

/** Strict UTF-8 decoder; `ignoreBOM` keeps a BOM in the output, as `toString("utf8")` did. */
const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true, },);

/**
 * Decode the bytes an agent asked to read as UTF-8 text. A NUL byte or an
 * invalid UTF-8 sequence means the file is not text: a lossy decode would hand
 * the agent mojibake it can edit and write back, silently changing the file's
 * bytes, so the read is refused with the typed error the other bridge
 * refusals use.
 * @param bytes - the bytes already read from the descriptor
 * @param path - the path the agent asked for, named in the refusal
 * @returns the file's text; a BOM and CRLF survive exactly as before
 * @throws {JsonRpcRequestError} when the bytes are not UTF-8 text
 */
function decodeSandboxedText(bytes: Uint8Array, path: string,): string {
  if (!bytes.includes(0,)) {
    try {
      return STRICT_UTF8.decode(bytes,);
    } catch {
      // not UTF-8 — refuse below
    }
  }

  log()?.warn("harness fs read refused — not UTF-8 text", { path, },);
  throw new JsonRpcRequestError(`the requested file "${path}" is not UTF-8 text and cannot be read`, -32000,);
}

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
 * confines it to the very root the asks are judged against. After open, the
 * live descriptor's real target is re-verified against the same scope and
 * secret guards (descriptor-bound, fail-closed), so a symlink swap between
 * the check and the open serves nothing outside the root.
 * @param root - the sandbox root the read is confined to
 * @param path - the path the agent asked for
 * @returns the file's text
 * @throws {JsonRpcRequestError} when the path escapes the root, names a secret
 *   file, is over the 1 MiB read cap, is not UTF-8 text, or the read fails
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

  // Hardened open first: openat2(RESOLVE_BENEATH) confines the open call
  // itself, so an escaping swap at the open call fails closed in the kernel.
  // Anything the hardened path cannot serve falls through to the legacy path
  // below, which keeps its descriptor-bound recheck as the SAFE FALLBACK.
  const target = await beneathTarget(root, resolved,);
  if (target !== null) {
    const bytes = await withBeneathFd(target.rootReal, target.rel, "read", async (fd,) => {
      await assertHandleWithinScope({ fd, }, root, resolved,);
      return readFdUpto(fd, MAX_READ_BYTES,);
    },);

    // Decoded OUTSIDE withBeneathFd: it swallows every throw so the caller can
    // fall back, and a non-text refusal must reach the agent instead.
    if (bytes !== null) { return decodeSandboxedText(bytes, path,); }
  }

  try {
    // A silent 1 MiB slice would hand the agent a truncated file that looks
    // complete; refuse oversized reads so the agent can narrow its request.
    const handle = await open(resolved, "r",);
    try {
      await assertHandleWithinScope(handle, root, resolved,);
      const { size, } = await handle.stat();
      if (size > MAX_READ_BYTES) {
        throw new JsonRpcRequestError(
          `the requested file is ${size} bytes, over the ${MAX_READ_BYTES}-byte fs/read_text_file limit`,
          -32000,
        );
      }

      const buffer = Buffer.alloc(MAX_READ_BYTES,);
      const { bytesRead, } = await handle.read(buffer, 0, MAX_READ_BYTES, 0,);
      return decodeSandboxedText(buffer.subarray(0, bytesRead,), path,);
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
 * The open itself is non-destructive (`r+`, else create-only `wx`) and the
 * live descriptor is re-verified before any byte is written, so a symlink
 * swap between the check and the open writes nothing outside the root.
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

  // A dangling leaf is chased to its would-be target by resolveWithinScope;
  // opening that target would create the destination of the link. Refuse it
  // before any open so nothing is created and the link stays untouched.
  const requested = resolve(root, path,);
  const leaf = await lstat(requested,).catch(() => null);
  if (leaf?.isSymbolicLink() === true) {
    try {
      await realpath(requested,);
    } catch {
      log()?.warn("harness fs write refused — dangling symlink", { root, path, },);
      throw new JsonRpcRequestError("the requested file is a dangling symlink and cannot be written", -32000,);
    }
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

  // Hardened open first: openat2(RESOLVE_BENEATH) confines the open call
  // itself, so an escaping swap at the open call fails closed in the kernel.
  // Anything the hardened path cannot serve falls through to the legacy path
  // below, which keeps its descriptor-bound recheck as the SAFE FALLBACK.
  const target = await beneathTarget(root, resolved,);
  if (target !== null) {
    const done = await withBeneathFd(target.rootReal, target.rel, "write", async (fd,) => {
      await assertHandleWithinScope({ fd, }, root, resolved,);
      return writeFdTruncated(fd, Buffer.from(content, "utf8",),);
    },);

    if (done === true) { return; }
  }

  try {
    const handle = await openForWrite(resolved,);
    try {
      await assertHandleWithinScope(handle, root, resolved,);
      await handle.truncate(0,);
      await handle.writeFile(content, "utf8",);
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error instanceof JsonRpcRequestError) { throw error; }
    log()?.warn("harness fs write failed", { root, path, },);
    throw new JsonRpcRequestError("the requested file could not be written", -32000,);
  }
}

/**
 * The configured sandbox root for one profile, resolved absolute. Absent =
 * undefined: an fs-capable profile refuses to spawn rather than falling back
 * to the process cwd; a non-fs profile keeps its connection cwd.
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
 * `sandboxRoot` (resolved absolute) or, for a thread, its own thread dir.
 * There is NO process.cwd() fallback: an fs-capable profile with no root
 * refuses to build its adapter.
 * A configured root also becomes the adapter's cwd, so the agent works in
 * the very directory its asks are judged against, and it confines the
 * `fs/read_text_file` and `fs/write_text_file` bridges — the advertised
 * capabilities are backed by real handlers, not by bridges that answer
 * "unsupported". A profile with `fs:false` advertises no bridges and keeps
 * its previous cwd; no filesystem path is widened by this composition.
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
    const configuredProfile = options.acp.profiles.find((p,) => p.name === profile);
    // A THREAD's FS root is its thread dir: the thread scope wins over
    // everything else, so a thread never works in (and is never judged
    // against) a directory another principal owns. Otherwise a per-turn
    // worktree root (passed as cwd by the selector) wins over the static
    // profile knob; only the registry's process-cwd default is never a root.
    const thread = opts?.thread;
    const threadRoot = thread?.root;
    // The read/write bridges are confined to the SAME root the asks are
    // judged against, so the advertised `fs` capabilities are backed. ACP
    // routes no permission ask through a file read or write.
    // Thread root, then per-turn cwd, then configured root. The registry's
    // process-cwd default is NOT a root: an fs-capable profile with none
    // refuses to spawn instead of bridging the server's own directory.
    const explicitCwd = opts?.cwd !== undefined && opts.cwd !== process.cwd() ? opts.cwd : undefined;
    const sandboxRoot = threadRoot ?? explicitCwd ?? configured;
    const fsCapable = configuredProfile?.fs !== false;
    if (fsCapable && sandboxRoot === undefined) {
      throw new HarnessFsRootRequiredError(profile,);
    }

    const root = sandboxRoot ?? opts?.cwd;
    // A thread carries a server-resolved user: that is the only identity an
    // MCP-over-ACP call may use. A shared/admin connection has none and gets
    // no bridge, so it cannot execute facade ops under a made-up principal.
    const mcp: McpOverAcpOptions | undefined = opts?.mcp ?? (thread === undefined
      ? undefined
      : {
        context: () => {
          const deps = defaultFacadeDeps();
          const rc = createRequestContext({
            userId: thread.userId,
            userRole: null,
            sessionId: null,
            principalKind: principalKind("user",),
          },);

          return facadeContextFromRequestContext(
            { ...rc, requestId: thread.threadId, },
            deps.database,
            deps.config,
          );
        },
      });

    const adapter = await baseFactory(profile, command, {
      ...opts,
      cwd: root,
      ...(fsCapable && root !== undefined
        ? {
          readTextFile: (path,) => readSandboxedText(root, path,),
          writeTextFile: (path, content,) => writeSandboxedText(root, path, content,),
        }
        : {}),
      ...(sandboxRoot === undefined ? {} : { sandboxRoot, }),
      ...(configuredProfile?.bwrapPath === undefined ? {} : { bwrapPath: configuredProfile.bwrapPath, }),
      protocolVersion: configuredProfile?.protocolVersion ?? opts?.protocolVersion,
      // A THREAD gets only thread-scoped servers: the admin profile's servers
      // would hand thread mount env to processes outside the thread's own
      // workspace (same rule as additionalDirectories below).
      mcpServers: thread ? opts?.mcpServers : configuredProfile?.mcpServers ?? opts?.mcpServers,
      // A THREAD's advertised workspace is exactly its thread dir: the admin
      // profile's extra roots would widen it past the thread's own FS root.
      additionalDirectories: thread
        ? undefined
        : configuredProfile?.additionalDirectories ?? opts?.additionalDirectories,
      mode: configuredProfile?.mode ?? opts?.mode,
      ...(mcp === undefined ? {} : { mcp, }),
      ...(options.terminal === undefined ? {} : { terminal: options.terminal, }),
      onPermissionRequest: (pending,) => {
        void permissions
          .submit({
            profile,
            pending,
            sandboxRoot: root ?? process.cwd(),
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
    // Config-file honkbox first (stored provider second), env fallback —
    // a config-only honkbox is probed by the selector without env vars.
    honkboxEndpoint: async () => {
      try {
        const resolved = await resolveHonkboxEndpoint({ config: loadConfig(), database: getDatabase(), },);
        if (resolved) { return resolved; }
      } catch {
        // fall through to the env read below
      }

      const baseUrl = process.env.HONKBOX_BASE_URL;
      return baseUrl ? { baseUrl, apiKey: process.env.HONKBOX_API_KEY, } : undefined;
    },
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
 * Whether boot composed a runtime. Stays false when the boot-time file config
 * had `harness.acp.enabled = false`; the admin settings override cannot revive
 * it without a restart.
 * @returns true when a runtime instance exists for this process.
 */
export function isHarnessRuntimeComposed(): boolean {
  return runtime !== null;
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
